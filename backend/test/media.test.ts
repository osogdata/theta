import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { config, resetConfig } from "../src/config.ts";
import { forgetPublicMedia } from "../src/modules/media/cache.ts";
import { IMMUTABLE_PUBLIC, PRIVATE_CACHE } from "../src/modules/media/serve.ts";
import {
  legacyMediaIds,
  legacyMediaRef,
  relocateEmojiHtml,
  relocateEmojiUrl,
} from "../src/modules/media/relocate.ts";
import {
  displayRendition,
  mediaUrlV1,
  mediaUrlV1Variant,
  renditionForVariant,
  signatureExpiry,
} from "../src/modules/media/sign-url.ts";
import {
  canonicalStorageUrl,
  mediaUrl,
  parseMediaUrl,
} from "../src/modules/media/url.ts";
import {
  ALLOWED_SIZES,
  COVER_VARIANT,
  EMOJI_SIZE,
  isVariant,
  MEDIA_VARIANTS,
  POSTER_VARIANT,
  SQUARE_VARIANT,
  SQUARE_VARIANT_2X,
  snapToAllowedSize,
  variantForSize,
  variantSize,
} from "../src/modules/media/variants.ts";
import { renderSquare, renderVariant } from "../src/modules/uploads/hygiene.ts";
import {
  originalKey,
  posterKey,
  resetUploadStore,
  squareKey,
  uploadStore,
  variantKey,
} from "../src/modules/uploads/store.ts";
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
 * The media endpoint.
 *
 * Three things are being proven here, and only the first is new behaviour:
 *
 *  1. AUTHORIZATION. An upload inherits the visibility of whatever references
 *     it, and every reference class is checked BY REFERENCE CLASS — because
 *     the failure mode this feature exists to prevent is exactly "one class
 *     was forgotten". Stage's data would have hidden most of them: it has five
 *     DM conversations and every notification test used public groups.
 *
 *  2. THE CLOSED VARIANT SET (F-6). A caller-chosen integer used to render and
 *     store an image on demand, unauthenticated.
 *
 *  3. STORE-AGNOSTIC DELIVERY (F-1). The same row serves from a directory and
 *     from an S3-shaped object store, over a real presigned redirect, with no
 *     row rewritten in between.
 *
 * The bytes are real bytes on a real filesystem and, for the S3 half, through
 * a real HTTP server speaking enough S3 for the AWS SDK. A mocked store cannot
 * fail the way a wrong storage key fails.
 */

let app: FastifyInstance;
let root: string;

// fixtures

/** A real PNG, so `sharp` can actually resize it. */
function pngBytes(width = 120, height = 90): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 30, g: 90, b: 150 },
    },
  })
    .png()
    .toBuffer();
}

/** A three-frame 900 x 600 animation (OSO-1421). */
async function animatedBytes(format: "gif" | "webp"): Promise<Buffer> {
  const frames = await Promise.all(
    [10, 120, 240].map((r) =>
      sharp({ create: { width: 900, height: 600, channels: 3, background: { r, g: 20, b: 20 } } }).png().toBuffer(),
    ),
  );
  return await sharp(frames, { join: { animated: true } })[format]({ delay: 100 }).toBuffer();
}

/**
 * An upload row WITH its bytes on disk, at the canonical storage key.
 *
 * `canonicalStorageUrl()` is the helper the ETL called (it was the fix for
 * F-1), so seeding through it is also a test that the value it produces is the
 * one the serving path resolves — which is what still matters now that the
 * migration itself is gone.
 */
async function seedUpload(
  options: {
    userId?: number | null;
    bytes?: Buffer;
    extension?: string;
    /** Stored `content_type`. Defaults to PNG, like the default bytes. */
    contentType?: string;
    /** Force a hash, to build the two-rows-one-file case on purpose. */
    sha1?: string;
  } = {},
): Promise<{ id: number; sha1: string; storageUrl: string; bytes: Buffer }> {
  const bytes = options.bytes ?? (await pngBytes());
  const extension = options.extension ?? "png";
  const contentType = options.contentType ?? "image/png";
  // A per-row salt by default, so two fixtures never share a storage key and
  // one test's cleanup cannot empty another's.
  const sha1 =
    options.sha1 ??
    createHash("sha1").update(bytes).update(uniq("salt")).digest("hex");
  const storageUrl = canonicalStorageUrl({ sha1, extension });

  await uploadStore().put(originalKey(sha1, extension), bytes, contentType);

  const rows = await admin<{ id: number }[]>`
    INSERT INTO uploads (user_id, sha1, original_filename, url, extension,
                         content_type, filesize, width, height)
    VALUES (${options.userId ?? null}, ${sha1}, ${`billede.${extension}`}, ${storageUrl},
            ${extension}, ${contentType}, ${bytes.byteLength}, 120, 90)
    RETURNING id`;
  return { id: Number(rows[0]!.id), sha1, storageUrl, bytes };
}

/*
 * `seedConversation` / `seedMessageWithAttachment` were deleted with the tier
 * table above: a DM attachment is a REFERENCE CLASS, and every reference class
 * is now walked in test/media-matrix.test.ts against the route that has a
 * principal. Nothing in this file asks who may see a file any more.
 */

/** GET a media URL, optionally as somebody. Reads take no CSRF token. */
function fetchAs(session: string | null, url: string) {
  return app.inject({
    method: "GET",
    url,
    ...(session ? { headers: { cookie: session } } : {}),
  });
}

/**
 * The two addresses this file drives since step 4.
 *
 * `/theta/media/<id>[/<variant>]` was ONE route that both authorized a VIEWER
 * and streamed the bytes. Step 4 deleted it and the job is split in two, which
 * is D16 rather than a rearrangement:
 *
 *   `signed(id, variant)`  `GET /api/v1/media/{id}/{variant}?exp=&sig=`
 *                          The BYTE route. It never looks at the session: the
 *                          URL's own signature is the authorization, or the
 *                          object is public tier. This is where delivery lives
 *                          — the store, the renditions, the CDN redirect, the
 *                          presign — so every test about DELIVERY uses it.
 *
 *   `unsigned(id, variant)` the same route with no credential at all. Serves
 *                          only public-tier objects, and that verdict is what
 *                          `publicTierFor` memoises — so the tier-cache tests
 *                          use this one.
 *
 *   `content(id)`          `GET /api/v1/uploads/{id}/content`. The VIEWER
 *                          route: it asks `resolveMedia` about this session
 *                          and answers 302 (to a signed or plain media URL) or
 *                          404. Every test about WHO MAY SEE WHAT uses it.
 */
const signed = (id: number, variant: "full" | "thumb" | "grid" = "full") =>
  mediaUrlV1(id, variant, false);

const signedVariant = (id: number, variant: string) => mediaUrlV1Variant(id, variant, false);

const unsigned = (id: number, variant = "full") => `/api/v1/media/${id}/${variant}`;

const content = (id: number) => `/api/v1/uploads/${id}/content`;

/** `GET /uploads/{id}/content` answers 302 for "yes" and 404 for "no". */
const SERVED = 302;

// setup

let owner: SeededUser;
let member: SeededUser;
let outsider: SeededUser;
let ownerSession: string;
let memberSession: string;
let outsiderSession: string;

let publicGroup: SeededGroup;
let privateGroup: SeededGroup;
let secretGroup: SeededGroup;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "theta-media-"));
  process.env.UPLOADS_DRIVER = "local";
  process.env.UPLOADS_LOCAL_ROOT = root;
  delete process.env.UPLOADS_PUBLIC_BASE_URL;
  // The verdict cache is a separate concern with its own test below; every
  // other test in this file wants the database's answer, not a memo of it.
  process.env.MEDIA_PUBLIC_CACHE_TTL_SECONDS = "0";
  resetConfig();
  resetUploadStore();
  forgetPublicMedia();

  app = await buildServer();
  await app.ready();

  owner = await createUser({ active: true });
  member = await createUser({ active: true });
  outsider = await createUser({ active: true });
  ownerSession = await signIn(owner.id);
  memberSession = await signIn(member.id);
  outsiderSession = await signIn(outsider.id);

  publicGroup = await createGroup({ privacyLevel: "public_group" });
  privateGroup = await createGroup({ privacyLevel: "private_group" });
  secretGroup = await createGroup({ privacyLevel: "secret_group" });
  for (const group of [publicGroup, privateGroup, secretGroup]) {
    await createMembership(owner.id, group.id, { role: "admin" });
    await createMembership(member.id, group.id);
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

// the URL builder

describe("the URL scheme", () => {
  it("names the row, never the storage path", () => {
    expect(mediaUrl(42)).toBe("/theta/media/42");
    expect(mediaUrl({ id: 42 }, "thumb")).toBe("/theta/media/42/thumb");
    expect(mediaUrl(42, "full")).toBe("/theta/media/42");
    expect(parseMediaUrl("/theta/media/42/s48")).toEqual({ id: 42, variant: "s48" });
    expect(parseMediaUrl("/theta/media/42")).toEqual({ id: 42, variant: "full" });
    expect(parseMediaUrl("/uploads/default/original/1X/x.png")).toBeNull();
  });

  /**
   * BLOCKER F-1, AS AN ASSERTION. The value the ETL writes into `uploads.url`
   * must be a pure function of (sha1, extension) — no hostname, no bucket, no
   * scheme, nothing that could differ between stage and production. Production
   * writes `//theta-seaweedfs-filer:8333/theta/original/1X/<sha>.png` today and
   * the key parser returns null for it, which would 404 every migrated image.
   */
  it("gives the ETL a storage URL with nothing environment-specific in it", () => {
    const sha1 = "a".repeat(40);
    expect(canonicalStorageUrl({ sha1, extension: "png" })).toBe(
      `/uploads/default/original/1X/${sha1}.png`,
    );
    expect(canonicalStorageUrl({ sha1, extension: null })).toBe(
      `/uploads/default/original/1X/${sha1}`,
    );
    for (const value of [
      canonicalStorageUrl({ sha1, extension: "png" }),
      mediaUrl(1),
    ]) {
      expect(value).not.toMatch(/^https?:|^\/\/|seaweedfs|theta-|:\d{2,}/);
    }
  });

  /**
   * RETIRED BY STEP 4, WITH THE FIELD IT WAS ABOUT. `avatar_template` carried
   * a literal `{size}` that the FRONTEND substituted an integer into, and this
   * asserted the substitution landed inside the VARIANT segment so the closed
   * set (F-6) stayed closed. §1.11 replaced the template with three concrete
   * URLs — `avatar: {small, medium, large}` from `http/serialize.ts#avatarObject`
   * — so there is no placeholder left to land anywhere, and
   * `mediaAvatarTemplate()` is deleted along with the serializers that emitted
   * it. The closure itself is asserted directly, below, and again in
   * test/media-attacks.test.ts's F-6 section.
   *
   * The one property worth keeping from it: every size next-app used to
   * substitute is still a NAMED VARIANT, which is what makes `avatarObject`'s
   * three URLs renderable at all.
   */
  it("keeps every avatar size the frontend asks for inside the closed set", () => {
    for (const size of [24, 32, 40, 48, 80, 90, 96, 256]) {
      expect(isVariant(variantForSize(size)), `size ${size}`).toBe(true);
    }
  });
});

// the allowlist

describe("variants", () => {
  it("is a closed set, and an integer is not a member of it", () => {
    expect(variantSize("full")).toBeNull();
    expect(variantSize("thumb")).toBe(128);
    expect(variantSize("card")).toBe(512);
    expect(variantSize("s48")).toBe(48);
    // The F-6 hole: any of these used to render and store an image.
    for (const junk of ["s137", "s4096", "s9", "137", "", "S48", "../x", "s48x"]) {
      expect(variantSize(junk), junk).toBeUndefined();
    }
    // Twenty-one renditions per upload, worst case (the two cover squares,
    // OSO-1429, and the custom emoji's own size). It was four thousand.
    expect(MEDIA_VARIANTS.length).toBeLessThanOrEqual(21);
    expect(variantForSize(512)).toBe("s512");
    expect(() => variantForSize(137)).toThrow(/no media variant/);
  });

  /**
   * The cover rendition is what makes "no cap on upload dimensions" (D4) safe:
   * covers used to serialize `full`, so an uncapped original could be painted
   * into a group header. It is ONE more name in the closed set, not a reopening
   * of it — and `s2048` is still not a member, because the size family is the
   * avatar vocabulary and a caller still cannot name a number.
   */
  it("adds `cover` at 2048 without letting a caller name 2048", () => {
    expect(variantSize(COVER_VARIANT)).toBe(2048);
    expect(isVariant("cover")).toBe(true);
    expect(variantSize("s2048")).toBeUndefined();
    expect(() => variantForSize(2048)).toThrow(/no media variant/);
    expect(ALLOWED_SIZES).toContain(2048);
  });

  /**
   * THE COVER'S SQUARE IS TWO NAMES, NOT A FAMILY (OSO-1429). Where the square
   * sits is the UPLOAD's, fixed with its bytes, so no caller can name a
   * position: an anonymous GET still has exactly two square renders per upload
   * to ask for.
   */
  it("adds the two cover squares without letting a caller name a position", () => {
    expect(variantSize(SQUARE_VARIANT)).toEqual({ square: 96 });
    expect(variantSize(SQUARE_VARIANT_2X)).toEqual({ square: 192 });
    for (const junk of ["sq48", "sq96-0", "sq96_50", "sq"]) {
      expect(variantSize(junk), junk).toBeUndefined();
    }
    expect(ALLOWED_SIZES.every((n) => typeof n === "number")).toBe(true);
  });

  it("adds `poster` as a name that is not a size", () => {
    expect(MEDIA_VARIANTS).toContain(POSTER_VARIANT);
    expect(variantSize(POSTER_VARIANT)).toBe("poster");
    // Nothing renders on demand at "poster": it is written by the transcode
    // job or it does not exist. So it must not widen the rendered-size set.
    expect(ALLOWED_SIZES.every((n) => typeof n === "number")).toBe(true);
    expect(isVariant("poster")).toBe(true);
  });

  /**
   * SNAPPING DID NOT INHERIT THE COVER'S CEILING, and that is deliberate.
   *
   * `snapToAllowedSize` is the LEGACY paths' rounding — `/user_avatar/57/…`,
   * `/uploads/…_600.png` — where the integer is caller-chosen. Snapping against
   * `ALLOWED_SIZES` would have quadrupled the largest render an anonymous GET
   * can ask for the moment `cover` put 2048 in that list, for URLs nobody
   * minted. `cover` is a new name; no legacy URL asks for it.
   */
  it("snaps a legacy size UP into the AVATAR set, never down, never to 2048", () => {
    expect(snapToAllowedSize(1)).toBe(ALLOWED_SIZES[0]);
    expect(snapToAllowedSize(48)).toBe(48);
    expect(snapToAllowedSize(137)).toBe(240);
    expect(snapToAllowedSize(600)).toBe(512);
    expect(snapToAllowedSize(99_999)).toBe(512);
  });
});

// derived-variant encoding

/**
 * `renderVariant` used to call the UPLOAD path's encoder, so a 128 px feed
 * thumbnail was written at mozjpeg q92 — a setting chosen for re-encoding a
 * member's full-resolution original without losing anything. Downscaling has
 * already discarded the detail q92 exists to preserve, so on a rendition that
 * quality is paid for and not received.
 *
 * These tests assert the two halves of that split: derived renditions are
 * materially cheaper than the upload path's settings, and NOTHING ELSE MOVED —
 * same format, same dimensions, same alpha, and `full` is still the original
 * bytes. The last one matters most: `deliverMedia` serves the ORIGINAL row's
 * `contentType` for every variant, so a rendition that changed format would be
 * served under a `Content-Type` that lies about it.
 */
describe("derived-variant encoding", () => {
  /** Noise: a flat colour compresses to nothing at any quality setting. */
  const photographic = (width: number, height: number) =>
    sharp({
      create: {
        width,
        height,
        channels: 3,
        background: { r: 90, g: 120, b: 60 },
        noise: { type: "gaussian", mean: 128, sigma: 28 },
      },
    })
      .jpeg({ quality: 92, mozjpeg: true })
      .toBuffer();

  it("encodes a jpeg rendition well below the upload path's settings", async () => {
    const original = await photographic(1600, 1200);
    const variant = await renderVariant(original, "jpeg", 512);

    // The same resize at the settings `prepareRaster` uses — which is exactly
    // what renderVariant did before the split.
    const atUploadQuality = await sharp(original)
      .resize({ width: 512, height: 512, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 92, mozjpeg: true })
      .toBuffer();

    expect(variant.length).toBeLessThan(atUploadQuality.length * 0.8);

    const meta = await sharp(variant).metadata();
    expect(meta.format).toBe("jpeg");
    expect(meta.width).toBe(512);
  });

  it("quantizes a png rendition without dropping its transparency", async () => {
    const original = await sharp({
      create: {
        width: 900,
        height: 900,
        channels: 4,
        background: { r: 40, g: 90, b: 150, alpha: 0.5 },
        noise: { type: "gaussian", mean: 128, sigma: 28 },
      },
    })
      .png({ compressionLevel: 9 })
      .toBuffer();

    const variant = await renderVariant(original, "png", 512);
    const atUploadQuality = await sharp(original)
      .resize({ width: 512, height: 512, fit: "inside", withoutEnlargement: true })
      .png({ compressionLevel: 9 })
      .toBuffer();

    expect(variant.length).toBeLessThan(atUploadQuality.length);

    const meta = await sharp(variant).metadata();
    expect(meta.format).toBe("png");
    expect(meta.width).toBe(512);
    // A transparent avatar that came back opaque would be a visible bug.
    expect(meta.hasAlpha).toBe(true);
  });

  it("keeps an animation in the 512 px card (OSO-1421) and the 144 px emoji only", async () => {
    for (const format of ["gif", "webp"] as const) {
      const card = await sharp(await renderVariant(await animatedBytes(format), format, 512), { animated: true }).metadata();
      expect([card.format, card.pages, card.width], format).toEqual([format, 3, 512]);
      const emoji = await sharp(await renderVariant(await animatedBytes(format), format, EMOJI_SIZE), { animated: true }).metadata();
      expect([emoji.format, emoji.pages, emoji.width], format).toEqual([format, 3, 144]);
      // `thumb` and `s128` share the 128 px cache key, and stay one frame.
      const thumb = await sharp(await renderVariant(await animatedBytes(format), format, 128), { animated: true }).metadata();
      expect(thumb.pages ?? 1, `${format} thumb`).toBe(1);
      const avatar = await sharp(await renderVariant(await animatedBytes(format), format, 48), { animated: true }).metadata();
      expect(avatar.pages ?? 1, `${format} avatar`).toBe(1);
    }
    // A still GIF or WebP gets the same resized still it always did.
    const still = await sharp({ create: { width: 900, height: 600, channels: 3, background: { r: 1, g: 2, b: 3 } } }).webp().toBuffer();
    const card = await sharp(await renderVariant(still, "webp", 512), { animated: true }).metadata();
    expect([card.pages ?? 1, card.width]).toEqual([1, 512]);
  });

  /**
   * With `animated`, sharp counts the pixel limit against every frame stacked.
   * A pre-port upload never passed `prepareUpload`'s check, so one whose frames
   * fit but whose stack does not must still render: as its first frame, which
   * is what every variant was before any of them animated.
   */
  it("renders an animation over the pixel limit as one frame instead of throwing", async () => {
    // 900 x 600 x 3 frames = 1.62 MP stacked; one frame is 0.54 MP.
    process.env.UPLOADS_MAX_IMAGE_MEGAPIXELS = "1";
    resetConfig();
    try {
      for (const size of [EMOJI_SIZE, 512]) {
        const meta = await sharp(await renderVariant(await animatedBytes("gif"), "gif", size), { animated: true }).metadata();
        expect([meta.pages ?? 1, meta.width], String(size)).toEqual([1, size]);
      }
    } finally {
      delete process.env.UPLOADS_MAX_IMAGE_MEGAPIXELS;
      resetConfig();
    }
  });

  /**
   * THE PALETTE THRESHOLD — the one setting here that can make an image WORSE
   *
   * `palette: true` quantizes to 256 colours. It is right for an avatar and
   * wrong for a cover, and until the cover rendition existed there was nothing
   * above 512 px for it to be wrong ON. `renderVariant` now serves every group,
   * profile and event cover at 2048, so this asserts the gate directly, by
   * counting the colours that survive.
   *
   * Measured on six photographic sources plus a smooth gradient, palette on vs
   * off: at 512 the encode is 64% smaller and SSIM stays at 0.985 mean — free.
   * At 2048 SSIM falls to 0.977 mean / 0.962 worst AND, on a smooth cover, the
   * palette file is TWICE the size, because dithering is high-frequency noise
   * and high-frequency noise is what PNG's row filters cannot compress. Above
   * 512 the setting costs fidelity and stops buying bytes.
   */
  const uniqueColours = async (png: Buffer) => {
    const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
    const seen = new Set<number>();
    for (let i = 0; i < data.length; i += info.channels) {
      seen.add((data[i]! << 16) | (data[i + 1]! << 8) | data[i + 2]!);
      if (seen.size > 1000) break;
    }
    return seen.size;
  };

  /** A smooth ramp: thousands of distinct colours, and nothing to hide in. */
  const gradient = async (width: number, height: number) => {
    const raw = Buffer.alloc(width * height * 3);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 3;
        raw[i] = Math.round(40 + (150 * x) / (width - 1));
        raw[i + 1] = Math.round(90 + (120 * x) / (width - 1));
        raw[i + 2] = Math.round(180 - (60 * y) / (height - 1));
      }
    }
    return await sharp(raw, { raw: { width, height, channels: 3 } })
      .png({ compressionLevel: 9 })
      .toBuffer();
  };

  it("quantizes a thumbnail-sized png rendition to a palette", async () => {
    const variant = await renderVariant(await gradient(2400, 800), "png", 512);
    expect(await sharp(variant).metadata().then((m) => m.width)).toBe(512);
    expect(await uniqueColours(variant)).toBeLessThanOrEqual(256);
  });

  it("does NOT quantize a cover-sized png rendition", async () => {
    const original = await gradient(2400, 800);
    const variant = await renderVariant(original, "png", 2048);

    expect(await sharp(variant).metadata().then((m) => m.width)).toBe(2048);
    // Full colour, not 256. A quantized cover bands or dithers across a
    // full-bleed group header; this is the assertion that stops it.
    expect(await uniqueColours(variant)).toBeGreaterThan(256);

    // And it is not a byte trade either: quantizing this would be LARGER.
    const quantized = await sharp(original)
      .resize({ width: 2048, height: 2048, fit: "inside", withoutEnlargement: true })
      .png({ compressionLevel: 9, palette: true })
      .toBuffer();
    expect(variant.length).toBeLessThan(quantized.length);
  });

  it("leaves `full` alone: the original bytes, not a re-encode", async () => {
    const original = await sharp({
      create: {
        width: 1200,
        height: 900,
        channels: 3,
        background: { r: 90, g: 120, b: 60 },
        noise: { type: "gaussian", mean: 128, sigma: 28 },
      },
    })
      .png({ compressionLevel: 9 })
      .toBuffer();
    const upload = await seedUpload({ userId: owner.id, bytes: original });

    const full = await fetchAs(null, signed(upload.id, "full"));
    expect(full.statusCode, full.body).toBe(200);
    expect(full.rawPayload.equals(original)).toBe(true);

    // And the rendition beside it is smaller, from the same row. `grid` is
    // the wire name for the 512 px `card` variant — see RENDITION_VARIANTS.
    const card = await fetchAs(null, signed(upload.id, "grid"));
    expect(card.statusCode, card.body).toBe(200);
    expect(card.rawPayload.length).toBeLessThan(full.rawPayload.length);
    // Same content-type for both, because neither changed format.
    expect(card.headers["content-type"]).toBe(full.headers["content-type"]);
  });

  /**
   * THE CEILING, END TO END. This is what the cover rendition is FOR: with no
   * dimension cap at upload (D4), a member can name any successful upload as a
   * group cover, and `full` would hand a 4000 px original to every visitor of
   * that group. `cover` bounds it at 2048 without capping what anyone may
   * upload, and without a new `deliverMedia` arm — the variant keeps the
   * original's format and `Content-Type`, which §1.3(b) requires.
   */
  it("bounds an uncapped original at 2048 when asked for `cover`", async () => {
    const original = await sharp({
      create: {
        width: 4000,
        height: 1333,
        channels: 3,
        background: { r: 90, g: 120, b: 60 },
        noise: { type: "gaussian", mean: 128, sigma: 28 },
      },
    })
      .jpeg({ quality: 92, mozjpeg: true })
      .toBuffer();
    const upload = await seedUpload({
      userId: owner.id,
      bytes: original,
      extension: "jpg",
    });

    const full = await fetchAs(null, mediaUrlV1Variant(upload.id, "full", false));
    expect(full.statusCode, full.body).toBe(200);
    expect((await sharp(full.rawPayload).metadata()).width).toBe(4000);

    const cover = await fetchAs(
      null,
      mediaUrlV1Variant(upload.id, COVER_VARIANT, false),
    );
    expect(cover.statusCode, cover.body).toBe(200);
    const meta = await sharp(cover.rawPayload).metadata();
    expect(meta.width).toBe(2048);
    // No format change, so no lying `Content-Type` — the constraint that made
    // this slice possible without touching `deliverMedia`.
    expect(meta.format).toBe("jpeg");
    expect(cover.headers["content-type"]).toBe(full.headers["content-type"]);
    expect(cover.rawPayload.length).toBeLessThan(full.rawPayload.length);
  });

  /**
   * A signature authorizes ONE variant. `cover` is signed for like any other,
   * so the existing mechanism covers it — no new case, and a `full` signature
   * replayed onto the `cover` path is still a 404.
   */
  it("will not serve `cover` on a signature minted for `full`", async () => {
    const upload = await seedUpload({ userId: owner.id, bytes: await pngBytes() });
    const forged = mediaUrlV1Variant(upload.id, "full", false).replace(
      "/full?",
      `/${COVER_VARIANT}?`,
    );
    expect((await fetchAs(null, forged)).statusCode).toBe(404);
  });
});

describe("a cover's square (OSO-1429)", () => {
  /** 300 x 100, a red third, a green third, a blue third. */
  const thirds = () =>
    sharp({ create: { width: 300, height: 100, channels: 3, background: { r: 0, g: 255, b: 0 } } })
      .composite([
        { input: { create: { width: 100, height: 100, channels: 3, background: { r: 255, g: 0, b: 0 } } }, left: 0, top: 0 },
        { input: { create: { width: 100, height: 100, channels: 3, background: { r: 0, g: 0, b: 255 } } }, left: 200, top: 0 },
      ])
      .png()
      .toBuffer();
  const colourOf = async (png: Buffer) => {
    const { dominant } = await sharp(png).stats();
    return dominant.r > 200 ? "red" : dominant.g > 200 ? "green" : dominant.b > 200 ? "blue" : "mixed";
  };

  it("cuts the square where `at` says along the longer side", async () => {
    const original = await thirds();
    for (const [at, colour] of [[0, "red"], [50, "green"], [100, "blue"]] as const) {
      const square = await renderSquare(original, "png", 96, at);
      const meta = await sharp(square).metadata();
      expect([meta.width, meta.height], `at ${at}`).toEqual([96, 96]);
      expect(await colourOf(square), `at ${at}`).toBe(colour);
    }
  });

  it("serves the uploader's square, and the centre for an upload nobody placed", async () => {
    const placed = await seedUpload({ userId: owner.id, bytes: await thirds() });
    await admin`UPDATE uploads SET square_at = 100 WHERE id = ${placed.id}`;
    const unplaced = await seedUpload({ userId: owner.id, bytes: await thirds() });

    const right = await fetchAs(null, mediaUrlV1Variant(placed.id, SQUARE_VARIANT_2X, false));
    expect(right.statusCode, right.body).toBe(200);
    expect(await colourOf(right.rawPayload)).toBe("blue");
    // Keyed by where it sits: the same bytes placed elsewhere are another object.
    expect(await uploadStore().exists(squareKey(placed.sha1, 192, 100, "png"))).toBe(true);

    const centre = await fetchAs(null, mediaUrlV1Variant(unplaced.id, SQUARE_VARIANT, false));
    expect(centre.statusCode, centre.body).toBe(200);
    expect(await colourOf(centre.rawPayload)).toBe("green");
    expect((await sharp(centre.rawPayload).metadata()).width).toBe(96);
  });
});

describe("the round trip", () => {
  it("serves the exact bytes back through the URL the serializer emits", async () => {
    const bytes = await pngBytes(64, 48);
    const upload = await seedUpload({ userId: owner.id, bytes });

    const res = await fetchAs(null, signed(upload.id));
    expect(res.statusCode, res.body).toBe(200);
    expect(res.rawPayload.equals(bytes)).toBe(true);
    expect(res.headers["content-type"]).toContain("image/png");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
  });

  it("renders an allowlisted variant once and reuses the stored object", async () => {
    const upload = await seedUpload({ userId: owner.id, bytes: await pngBytes(400, 300) });

    const first = await fetchAs(null, signed(upload.id, "thumb"));
    expect(first.statusCode, first.body).toBe(200);
    expect((await sharp(first.rawPayload).metadata()).width).toBe(128);

    // It is IN THE STORE, keyed by (sha1, size) — no row to keep in sync.
    expect(await uploadStore().exists(variantKey(upload.sha1, 128, "png"))).toBe(true);

    const second = await fetchAs(null, signed(upload.id, "thumb"));
    expect(second.rawPayload.equals(first.rawPayload)).toBe(true);
  });

  /**
   * OSO-1421: `renditions.grid` is what the web draws a message's, comment's
   * and post's pictures from, a lone one included, so a one-frame card froze
   * every GIF. The grid's card keeps the animation, capped at 512 px, and so
   * does the 144 px `emoji` variant every custom emoji is served at; the
   * thumbnail stays a still.
   */
  it("serves an animated GIF's grid card and emoji animated, and its thumb as one frame", async () => {
    const upload = await seedUpload({ userId: owner.id, bytes: await animatedBytes("gif"), extension: "gif", contentType: "image/gif" });

    const grid = await fetchAs(null, signed(upload.id, "grid"));
    expect(grid.statusCode, grid.body).toBe(200);
    const card = await sharp(grid.rawPayload, { animated: true }).metadata();
    expect(card.pages).toBe(3);
    expect([card.width, card.pageHeight]).toEqual([512, 341]);

    const thumb = await fetchAs(null, signed(upload.id, "thumb"));
    expect((await sharp(thumb.rawPayload, { animated: true }).metadata()).pages).toBe(1);

    const emoji = await fetchAs(null, signedVariant(upload.id, "emoji"));
    expect(emoji.statusCode, emoji.body).toBe(200);
    const small = await sharp(emoji.rawPayload, { animated: true }).metadata();
    expect([small.pages, small.width, small.pageHeight]).toEqual([3, 144, 96]);
  });

  /**
   * THETA-APP-6R: a truncated PNG made every request for its card a 500 and a
   * Sentry event. Now the rendition answers 404, the original still serves,
   * and nothing is stored under the variant key.
   */
  it("404s a rendition of an original that cannot be decoded, and still serves the original", async () => {
    const whole = await pngBytes(400, 300);
    const truncated = whole.subarray(0, Math.floor(whole.length / 2));
    const upload = await seedUpload({ userId: owner.id, bytes: truncated });

    for (let i = 0; i < 2; i++) {
      const card = await fetchAs(null, signed(upload.id, "thumb"));
      expect(card.statusCode, card.body).toBe(404);
    }
    expect(await uploadStore().exists(variantKey(upload.sha1, 128, "png"))).toBe(false);

    const full = await fetchAs(null, signed(upload.id, "full"));
    expect(full.statusCode).toBe(200);
    expect(full.rawPayload.equals(truncated)).toBe(true);
  });

  it("404s a variant that is not in the allowlist, without rendering it", async () => {
    const upload = await seedUpload({ userId: owner.id });
    for (const variant of ["s137", "s4096", "1024", "original", "s48/../x"]) {
      const res = await fetchAs(ownerSession, unsigned(upload.id, variant));
      expect(res.statusCode, variant).toBe(404);
    }
    expect(await uploadStore().exists(variantKey(upload.sha1, 137, "png"))).toBe(false);
  });

  /**
   * The answer changed at the credential, and that is the point.
   *
   * `/theta/media/<id>/thumb` handed back the ORIGINAL for anything sharp
   * cannot resize — correct for a ROUTE, because the variant vocabulary is
   * shared by every kind of upload and asking a document for a thumbnail is
   * not an error. For a SIGNATURE it is a widening: a `thumb` URL minted to
   * show a preview would serve the whole contract behind it, which is the
   * finding test/media-attacks.test.ts B names.
   *
   * `GET /api/v1/media/{id}/{variant}` refuses instead (`keyFor(row, size)?.size
   * == null` -> 404). So both halves are asserted here: the rendition is
   * refused, and `full` — which asks for no resize at all — still returns the
   * exact bytes.
   */
  it("refuses a RENDITION of something unresizable, and serves its original", async () => {
    const pdf = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(64, 0x20)]);
    const upload = await seedUpload({
      userId: owner.id,
      bytes: pdf,
      extension: "pdf",
    });
    expect((await fetchAs(null, signed(upload.id, "thumb"))).statusCode).toBe(404);

    const res = await fetchAs(null, signed(upload.id, "full"));
    expect(res.statusCode, res.body).toBe(200);
    expect(res.rawPayload.equals(pdf)).toBe(true);
  });
});

// the poster

/**
 * THE ONE VARIANT THE ROUTE NEVER PRODUCES — media-pipeline §3.6.
 *
 * Every other name above is answered by rendering the original if the object
 * is missing. `poster` is answered by the store or not at all, which is what
 * lets a new name into the closed set without giving an anonymous GET a new
 * way to spend CPU. The three cases below are the whole of that contract: the
 * job wrote it (200, and a `Content-Type` that disagrees with the row's, the
 * only variant that legitimately does), the job did not (404, nothing
 * rendered), and the upload is not a video at all (404, not the original).
 */
describe("poster", () => {
  const JPEG = Buffer.from(
    "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==",
    "base64",
  );

  it("serves the job-written still as image/jpeg for a video", async () => {
    // seedUpload stores every fixture as image/png; keyFor decides by
    // EXTENSION, and the route's Content-Type for a poster is hard-coded,
    // so that is fine here.
    const upload = await seedUpload({ userId: owner.id, bytes: Buffer.from("mp4"), extension: "mp4" });
    await uploadStore().put(posterKey(upload.sha1), JPEG, "image/jpeg");

    const res = await fetchAs(null, mediaUrlV1Variant(upload.id, POSTER_VARIANT, false));
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers["content-type"]).toMatch(/^image\/jpeg/);
    expect(res.headers.etag).toContain("-poster");
    expect(res.rawPayload.equals(JPEG)).toBe(true);
  });

  it("404s a video whose poster was never written — nothing renders on demand", async () => {
    const upload = await seedUpload({ userId: owner.id, bytes: Buffer.from("mp4"), extension: "mp4" });
    const res = await fetchAs(null, mediaUrlV1Variant(upload.id, POSTER_VARIANT, false));
    expect(res.statusCode).toBe(404);
    expect(await uploadStore().exists(posterKey(upload.sha1))).toBe(false);
  });

  it("404s a poster request for an image — the name belongs to video", async () => {
    const upload = await seedUpload({ userId: owner.id, bytes: Buffer.from("png"), extension: "png" });
    const res = await fetchAs(null, mediaUrlV1Variant(upload.id, POSTER_VARIANT, false));
    expect(res.statusCode).toBe(404);
  });
});

/**
 * THE TIER TABLE — MOVED, NOT DELETED. test/media-matrix.test.ts OWNS IT NOW.
 *
 * Sixteen tests stood here, one per way an upload can be referenced, each
 * driving `/theta/media/<id>` as four or five principals. Step 4 deleted that
 * route, and the question it asked — WHICH VIEWER MAY HAVE THESE BYTES — moved
 * to `GET /api/v1/uploads/{id}/content` rather than disappearing (D16 split
 * the viewer check off the byte route; see the header of
 * `src/routes/v1/media.ts`).
 *
 * IT IS NOT RE-POINTED HERE BECAUSE IT WOULD BE THE SECOND COPY.
 * test/media-matrix.test.ts already walks EVERY reference class x EVERY actor
 * x EVERY privacy level against that exact route — nine classes, thirteen
 * actors, five groups, plus the byte-identical-404 assertion these tests made
 * one at a time. That file is a strict superset of what stood here, it writes
 * the matrix out as an artefact, and it carries the same tests for the
 * SURVIVING compatibility address. Two files failing for one reason is not
 * two tests.
 *
 * WHAT THIS FILE KEEPS is what the matrix does not do: DELIVERY. The round
 * trip, the rendition store, the tier memo, the S3 driver, the CDN redirect,
 * the presign and the cache headers are all below, and all of them are about
 * how the bytes come back rather than about who may have them.
 */

// the surviving compatibility address

/**
 * `GET /uploads/*` IS THE ONE ADDRESS STEP 4 KEPT, and this is the DELIVERY
 * half of its story: that the bytes really do come back through a string
 * written inside a migrated post body. `src/routes/compat-uploads.ts` argues
 * why it survived and states the count that has to be run before it can go.
 *
 * THE ACL HALF — the same predicate as `/api/v1/uploads/{id}/content`, per
 * reference class and per actor — is test/media-matrix.test.ts §3, and the
 * ADVERSARIAL half (traversal, hash collision, and the four deleted siblings
 * asserted gone) is test/media-attacks.test.ts D.
 */
describe("GET /uploads/* — the address inside a migrated post body", () => {
  /**
   * THE BEHAVIOUR CHANGE, ASSERTED WHERE IT MATTERS MOST. Old cooked HTML and
   * every already-shared link carry `/uploads/default/original/1X/…`. Those
   * paths still answer — they have to, they are in ten thousand post bodies —
   * but they run the SAME predicate now, so a link to private content that was
   * shared outside the group stops working. That is the feature.
   */
  it("applies the same predicate as the media endpoint", async () => {
    const upload = await seedUpload();
    const postId = await createPost({
      groupId: privateGroup.id,
      authorId: owner.id,
      bodyRaw: "internt billede",
    });
    await admin`
      INSERT INTO post_attachments (post_id, upload_id, position, kind)
      VALUES (${postId}, ${upload.id}, 0, 'image')`;

    expect((await fetchAs(null, upload.storageUrl)).statusCode).toBe(404);
    expect((await fetchAs(outsiderSession, upload.storageUrl)).statusCode).toBe(404);
    expect((await fetchAs(memberSession, upload.storageUrl)).statusCode).toBe(200);
    // …and the v1 viewer route agrees, which is the whole claim: ONE predicate,
    // two addresses.
    expect((await fetchAs(null, content(upload.id))).statusCode).toBe(404);
    expect((await fetchAs(outsiderSession, content(upload.id))).statusCode).toBe(404);
    expect((await fetchAs(memberSession, content(upload.id))).statusCode).toBe(SERVED);
  });

  it("still serves a public-tier upload to a signed-out visitor", async () => {
    const upload = await seedUpload();
    const postId = await createPost({
      groupId: publicGroup.id,
      authorId: owner.id,
      bodyRaw: "offentligt billede",
    });
    await admin`
      INSERT INTO post_attachments (post_id, upload_id, position, kind)
      VALUES (${postId}, ${upload.id}, 0, 'image')`;

    const res = await fetchAs(null, upload.storageUrl);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.rawPayload.equals(upload.bytes)).toBe(true);
  });

  /**
   * A DERIVED VARIANT HAS NO ROW. `default/optimized/1X/<sha1>_<size>.<ext>` is
   * a rendition addressed directly — what a cached page or a CDN retry looks
   * like — so it is resolved back to its original BY CONTENT HASH and the size
   * is SNAPPED into the allowlist rather than honoured. That snap is what stops
   * this path being F-6 by another name, and it is now the LAST address in the
   * system where a caller-chosen integer reaches a renderer.
   */
  it("snaps an optimized key's size into the closed set rather than honouring it", async () => {
    const upload = await seedUpload({ bytes: await pngBytes(600, 600) });
    const postId = await createPost({
      groupId: publicGroup.id,
      authorId: owner.id,
      bodyRaw: "offentligt",
    });
    await admin`
      INSERT INTO post_attachments (post_id, upload_id, position, kind)
      VALUES (${postId}, ${upload.id}, 0, 'image')`;

    for (const asked of [3, 57, 137, 999]) {
      const res = await fetchAs(
        null,
        `/uploads/default/optimized/1X/${upload.sha1}_${asked}.png`,
      );
      expect(res.statusCode, `size ${asked}`).toBe(200);
      const meta = await sharp(res.rawPayload).metadata();
      expect(ALLOWED_SIZES, `asked ${asked}, got ${meta.width}`).toContain(
        Math.max(meta.width!, meta.height!),
      );
    }
    // Outside the parser's range: refused outright, never clamped and rendered.
    expect(
      (await fetchAs(null, `/uploads/default/optimized/1X/${upload.sha1}_99999.png`))
        .statusCode,
    ).toBe(404);
  });

  /**
   * DELIVERY SEMANTICS ON THE COMPAT PATH — moved here from test/uploads.test.ts
   *
   * A migrated post body's `<img src>` is fetched by a BROWSER, not by our
   * client, so the conditional and range machinery on this route is what a
   * browser actually uses: an `ETag` it revalidates with, and a `Range` a
   * `<video>` seeks with. Neither is exercised anywhere else, and both live in
   * `deliverMedia` — shared with `/api/v1/media`, so a regression here is a
   * regression there.
   */
  it("answers 304 for a cached copy, and 206 for a byte range", async () => {
    const bytes = await pngBytes(200, 200);
    const upload = await seedUpload({ bytes });
    const postId = await createPost({
      groupId: publicGroup.id,
      authorId: owner.id,
      bodyRaw: "offentligt billede",
    });
    await admin`
      INSERT INTO post_attachments (post_id, upload_id, position, kind)
      VALUES (${postId}, ${upload.id}, 0, 'image')`;

    const first = await fetchAs(null, upload.storageUrl);
    expect(first.statusCode, first.body).toBe(200);
    const etag = first.headers.etag as string;
    expect(etag).toBeTruthy();

    const revalidated = await app.inject({
      method: "GET",
      url: upload.storageUrl,
      headers: { "if-none-match": etag },
    });
    expect(revalidated.statusCode).toBe(304);

    const ranged = await app.inject({
      method: "GET",
      url: upload.storageUrl,
      headers: { range: "bytes=0-9" },
    });
    expect(ranged.statusCode).toBe(206);
    expect(ranged.headers["content-range"]).toBe(`bytes 0-9/${bytes.byteLength}`);
    expect(ranged.rawPayload.byteLength).toBe(10);
    expect(ranged.rawPayload.equals(bytes.subarray(0, 10))).toBe(true);

    // Android's player asks from the very end once it has read everything,
    // and takes only 416 + the size as end of file (THETA-APP-19).
    const pastEnd = await app.inject({
      method: "GET",
      url: upload.storageUrl,
      headers: { range: `bytes=${bytes.byteLength}-` },
    });
    expect(pastEnd.statusCode).toBe(416);
    expect(pastEnd.headers["content-range"]).toBe(`bytes */${bytes.byteLength}`);
  });

  /**
   * THE HARDENING HEADERS TRAVEL WITH THE BYTES, on this route as on the v1
   * one. An SVG served from our origin without them is stored XSS, and this
   * address is the one inside content the server rendered — the worst place
   * for them to be missing.
   */
  it("carries the hardening headers a stored SVG depends on", async () => {
    const upload = await seedUpload({ bytes: await pngBytes(20, 20) });
    const postId = await createPost({
      groupId: publicGroup.id,
      authorId: owner.id,
      bodyRaw: "offentligt",
    });
    await admin`
      INSERT INTO post_attachments (post_id, upload_id, position, kind)
      VALUES (${postId}, ${upload.id}, 0, 'image')`;

    const res = await fetchAs(null, upload.storageUrl);
    expect(res.statusCode).toBe(200);
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(String(res.headers["content-security-policy"])).toContain("sandbox");
  });

  it("404s a storage path with no row behind it", async () => {
    const res = await fetchAs(
      null,
      `/uploads/default/original/1X/${"0".repeat(40)}.png`,
    );
    expect(res.statusCode).toBe(404);
  });

  /**
   * RETIRED WITH THEIR ROUTES, listed so a reader does not go looking:
   *
   *   "serve /user_avatar/<size>/<id>.png and snap the size" — the route is
   *      deleted; nothing in this backend ever minted one. The SNAP it
   *      exercised is asserted above, on the address that still has it.
   *   "resolve a shared content hash to a row THIS viewer may have" — that was
   *      `/uploads/short-url/<base62>`, whose `upload://` scheme C1 deleted.
   *      By-hash resolution survives on the optimized key and is probed
   *      adversarially in test/media-attacks.test.ts ("do not let a shared
   *      content hash launder a protected row").
   *   "keep the letter avatar open — it references no upload at all" — moved
   *      to `/api/v1/media/letter-avatars/{letter}/{size}.png`; covered in
   *      test/media-matrix.test.ts and test/media-attacks.test.ts.
   */
});


// the tokens

/**
 * RETIRED WITH `src/modules/media/signing.ts`.
 *
 * Three tests stood here for the `?t=<expiry>.<mac>` token over
 * `/theta/media/<id>` — that it authorized one id at one variant, that it
 * expired and refused a tampered signature, and that `signedMediaUrl()` built
 * an absolute URL through the one `FRONTEND_URL` accessor. Step 4 deleted the
 * route, which left that module with no caller in `src/` at all, so the module
 * went with it.
 *
 * THE CREDENTIAL THAT REPLACED IT IS `modules/media/sign-url.ts` — `?exp=&sig=`
 * over `/api/v1/media/{id}/{variant}` — and every property above is asserted
 * against it, in the files that own the byte route:
 *
 *   one id, one rendition   test/media-matrix.test.ts, "refuses a signature
 *                           minted for a DIFFERENT upload" and "refuses a
 *                           `thumb` signature used against `full`"
 *   expiry and forgery      the same file, "refuses an EXPIRED signature" and
 *                           "refuses a forged signature"
 *   a shared window         "mints a BYTE-IDENTICAL url for every viewer
 *                           inside the same window" — a property the old token
 *                           did not have and could not have been tested for
 *   bearer, and revocation  test/media-attacks.test.ts B
 *
 * The one property with no home elsewhere is asserted here, because it is what
 * makes a signed `<img src>` cacheable at all.
 */
describe("the v1 signature window", () => {
  it("mints one expiry for the whole window, so two viewers share a URL", () => {
    const now = Date.now();
    expect(signatureExpiry(now)).toBe(signatureExpiry(now + 1));
    expect(signatureExpiry(now)).toBeGreaterThan(Math.floor(now / 1000));
    expect(signed(5, "thumb")).toContain("/api/v1/media/5/thumb?exp=");
  });

  /**
   * THE FIRST SECOND OF A WINDOW IS NOT A SPECIAL CASE — and it used to be.
   *
   * "Two viewers share a URL" above only ever samples `now` and `now + 1ms`,
   * so it never looked at a window BOUNDARY. `signatureExpiry` was
   * `ceil((s + window) / window) * window`, which is two boundaries out for
   * every second of a window except the first, where it is one. So a viewer
   * served at 10:00:00 got `exp=11:00:00` and everyone served for the rest of
   * that hour got `exp=12:00:00`: two addresses for one object inside one
   * window — a cache miss on the CDN and in the browser, on exactly the
   * property the rounding exists to provide — and a credential that died an
   * hour before its neighbours'.
   *
   * The second assertion is the other half, and it is the one
   * `src/http/state.ts#refreshLead` builds its "at most one full re-read per
   * window per client" theorem on: life at mint must EXCEED one window, or a
   * token minted on the boundary can declare itself stale a second later.
   *
   * Every second of a whole window, because a property that holds on 3599 of
   * 3600 seconds is precisely the kind that ships.
   */
  it("mints that one expiry on the window's FIRST second too", () => {
    const window = config().MEDIA_SIGNED_WINDOW_SECONDS;
    const start = Math.floor(Date.now() / 1000 / window) * window;
    const expected = signatureExpiry(start * 1000);

    expect(expected, "two boundaries out, so life at mint exceeds one window").toBe(
      start + 2 * window,
    );
    for (let s = start; s < start + window; s++) {
      expect(signatureExpiry(s * 1000), `second ${s - start} of the window`).toBe(
        expected,
      );
    }
  });
});

// the tier cache

describe("the public-tier cache", () => {
  it("answers a public upload without a query, and expires", async () => {
    process.env.MEDIA_PUBLIC_CACHE_TTL_SECONDS = "60";
    resetConfig();
    forgetPublicMedia();
    try {
      const upload = await seedUpload();
      const postId = await createPost({
        groupId: publicGroup.id,
        authorId: owner.id,
        bodyRaw: "cache mig",
      });
      await admin`
        INSERT INTO post_attachments (post_id, upload_id, position, kind)
        VALUES (${postId}, ${upload.id}, 0, 'image')`;

      expect((await fetchAs(null, unsigned(upload.id))).statusCode).toBe(200);

      // Delete every reference. The cached PUBLIC verdict keeps serving it —
      // this is the documented staleness window, asserted rather than hoped
      // for, and it is why the setting exists.
      await admin`DELETE FROM post_attachments WHERE upload_id = ${upload.id}`;
      expect((await fetchAs(null, unsigned(upload.id))).statusCode).toBe(200);

      // Dropping the memo re-asks the database, which now says no.
      forgetPublicMedia(upload.id);
      expect((await fetchAs(null, unsigned(upload.id))).statusCode).toBe(404);
    } finally {
      process.env.MEDIA_PUBLIC_CACHE_TTL_SECONDS = "0";
      resetConfig();
      forgetPublicMedia();
    }
  });

  it("never caches a protected verdict", async () => {
    process.env.MEDIA_PUBLIC_CACHE_TTL_SECONDS = "60";
    resetConfig();
    forgetPublicMedia();
    try {
      const upload = await seedUpload();
      const postId = await createPost({
        groupId: privateGroup.id,
        authorId: owner.id,
        bodyRaw: "privat",
      });
      await admin`
        INSERT INTO post_attachments (post_id, upload_id, position, kind)
        VALUES (${postId}, ${upload.id}, 0, 'image')`;

      // A member warms whatever there is to warm…
      expect((await fetchAs(memberSession, content(upload.id))).statusCode).toBe(SERVED);
      // …and an outsider is still refused, because nothing about a protected
      // verdict is viewer-independent and none of it is memoised.
      expect((await fetchAs(outsiderSession, content(upload.id))).statusCode).toBe(404);
      expect((await fetchAs(null, content(upload.id))).statusCode).toBe(404);
      // …nor unsigned on the byte route, which is where the memo lives.
      expect((await fetchAs(memberSession, unsigned(upload.id))).statusCode).toBe(404);
    } finally {
      process.env.MEDIA_PUBLIC_CACHE_TTL_SECONDS = "0";
      resetConfig();
      forgetPublicMedia();
    }
  });
});

/**
 * THE S3 DRIVER — against an S3-shaped fake, over real HTTP.
 *
 * WHAT THIS PROVES: that the app signs a URL the object store's own GET
 * accepts, that it redirects instead of proxying, and that the SAME upload row
 * serves correctly from a store that is not a directory (blocker F-1).
 *
 * WHAT IT CANNOT PROVE: that SeaweedFS honours a presigned GET. Nothing on
 * this host can reach one. The fake below accepts the signature rather than
 * verifying it, which is the honest limit of a local test — production
 * verification is outstanding and `MEDIA_PROTECTED_DELIVERY=stream` is the
 * one-variable fallback if it fails.
 */

describe("the s3 driver", () => {
  const bucket = "theta-media";
  const objects = new Map<string, { body: Buffer; contentType: string | null }>();
  let fake: Server;
  let endpoint: string;
  /** Presigned GETs the fake actually received, for the redirect assertions. */
  const presignedHits: string[] = [];

  beforeAll(async () => {
    fake = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      const key = decodeURIComponent(url.pathname.replace(`/${bucket}/`, ""));
      if (url.searchParams.has("X-Amz-Signature")) presignedHits.push(key);

      if (req.method === "PUT") {
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          objects.set(key, {
            body: Buffer.concat(chunks),
            contentType: req.headers["content-type"] ?? null,
          });
          res.writeHead(200).end();
        });
        return;
      }

      const object = objects.get(key);
      if (!object) {
        res.writeHead(404, { "content-type": "application/xml" });
        res.end("<Error><Code>NoSuchKey</Code></Error>");
        return;
      }
      const headers: Record<string, string> = {
        "content-length": String(object.body.byteLength),
        etag: `"${createHash("md5").update(object.body).digest("hex")}"`,
        ...(object.contentType ? { "content-type": object.contentType } : {}),
      };
      if (req.method === "HEAD") {
        res.writeHead(200, headers).end();
        return;
      }
      res.writeHead(200, headers).end(object.body);
    });

    await new Promise<void>((resolve) => fake.listen(0, "127.0.0.1", resolve));
    endpoint = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;

    process.env.UPLOADS_DRIVER = "s3";
    process.env.UPLOADS_S3_BUCKET = bucket;
    process.env.UPLOADS_S3_ENDPOINT = endpoint;
    process.env.UPLOADS_S3_ACCESS_KEY_ID = "test-key";
    process.env.UPLOADS_S3_SECRET_ACCESS_KEY = "test-secret";
    process.env.UPLOADS_S3_FORCE_PATH_STYLE = "1";
    resetConfig();
    resetUploadStore();
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => fake.close(() => resolve()));
    process.env.UPLOADS_DRIVER = "local";
    for (const key of [
      "UPLOADS_S3_BUCKET",
      "UPLOADS_S3_ENDPOINT",
      "UPLOADS_S3_ACCESS_KEY_ID",
      "UPLOADS_S3_SECRET_ACCESS_KEY",
      "UPLOADS_S3_FORCE_PATH_STYLE",
      "UPLOADS_PUBLIC_BASE_URL",
      "MEDIA_PROTECTED_DELIVERY",
    ]) {
      delete process.env[key];
    }
    resetConfig();
    resetUploadStore();
  });

  it("round-trips the same row's bytes through an object store", async () => {
    const bytes = await pngBytes(90, 90);
    // Seeded the same way as every local-driver fixture: `seedUpload` writes
    // through `uploadStore()`, which is now the S3 driver. NO ROW CHANGED —
    // that is the whole point of a storage-agnostic URL.
    const upload = await seedUpload({ userId: owner.id, bytes });
    expect(objects.has(originalKey(upload.sha1, "png"))).toBe(true);

    // The app AUTHORIZES and then gets out of the way, so the round trip is
    // two hops by design — 302, then the store. Following it is the test.
    const res = await fetchAs(null, signed(upload.id));
    expect(res.statusCode, res.body).toBe(302);
    const fetched = await fetch(res.headers.location as string);
    expect(fetched.status).toBe(200);
    expect(Buffer.from(await fetched.arrayBuffer()).equals(bytes)).toBe(true);
  });

  it("302s protected media to a presigned GET the store then serves", async () => {
    process.env.MEDIA_PROTECTED_DELIVERY = "presign";
    resetConfig();

    const upload = await seedUpload({ userId: owner.id });
    const res = await fetchAs(null, signed(upload.id));

    expect(res.statusCode, res.body).toBe(302);
    const location = res.headers.location as string;
    expect(location.startsWith(`${endpoint}/${bucket}/`)).toBe(true);
    expect(location).toContain("X-Amz-Signature=");
    expect(location).toContain("X-Amz-Expires=300");
    // Private, and shorter than the signature it points at.
    expect(res.headers["cache-control"]).toBe("private, max-age=240");

    // The signed URL really fetches the bytes from the store.
    const fetched = await fetch(location);
    expect(fetched.status).toBe(200);
    expect(Buffer.from(await fetched.arrayBuffer()).equals(upload.bytes)).toBe(true);
    expect(presignedHits).toContain(originalKey(upload.sha1, "png"));
  });

  it("streams instead when MEDIA_PROTECTED_DELIVERY=stream", async () => {
    process.env.MEDIA_PROTECTED_DELIVERY = "stream";
    resetConfig();

    const upload = await seedUpload({ userId: owner.id });
    const res = await fetchAs(null, signed(upload.id));
    expect(res.statusCode, res.body).toBe(200);
    expect(res.rawPayload.equals(upload.bytes)).toBe(true);

    process.env.MEDIA_PROTECTED_DELIVERY = "presign";
    resetConfig();
  });

  it("sends PUBLIC media to the CDN, and protected media never there", async () => {
    process.env.UPLOADS_PUBLIC_BASE_URL = "https://cdn.theta.dk";
    resetConfig();
    resetUploadStore();
    try {
      const open = await seedUpload();
      const postId = await createPost({
        groupId: publicGroup.id,
        authorId: owner.id,
        bodyRaw: "offentligt",
      });
      await admin`
        INSERT INTO post_attachments (post_id, upload_id, position, kind)
        VALUES (${postId}, ${open.id}, 0, 'image')`;

      const cdn = await fetchAs(null, unsigned(open.id));
      expect(cdn.statusCode, cdn.body).toBe(302);
      expect(cdn.headers.location).toBe(
        `https://cdn.theta.dk/${bucket}/${originalKey(open.sha1, "png")}`,
      );
      expect(cdn.headers["cache-control"]).toContain("immutable");

      // A protected upload must NOT be sent to a cache that cannot evaluate
      // the predicate, however configured the CDN is.
      const closed = await seedUpload({ userId: owner.id });
      const protectedRes = await fetchAs(null, signed(closed.id));
      expect(protectedRes.statusCode).toBe(302);
      expect(protectedRes.headers.location).not.toContain("cdn.theta.dk");
      expect(protectedRes.headers.location).toContain("X-Amz-Signature=");
    } finally {
      delete process.env.UPLOADS_PUBLIC_BASE_URL;
      resetConfig();
      resetUploadStore();
    }
  });

  // OSO-1628: a page's `fetch` cannot read the CDN or the store (no CORS
  // there), and their headers are not ours, so a download never leaves.
  it("streams ?download=1 from here as an attachment, on both arms", async () => {
    process.env.UPLOADS_PUBLIC_BASE_URL = "https://cdn.theta.dk";
    resetConfig();
    resetUploadStore();
    try {
      const open = await seedUpload();
      const postId = await createPost({ groupId: publicGroup.id, authorId: owner.id, bodyRaw: "offentligt" });
      await admin`
        INSERT INTO post_attachments (post_id, upload_id, position, kind)
        VALUES (${postId}, ${open.id}, 0, 'image')`;
      const closed = await seedUpload({ userId: owner.id });

      // A migrated body's file link is the compat address, not a media one.
      const compat = `/uploads/${originalKey(open.sha1, "png")}`;
      expect((await fetchAs(null, compat)).statusCode).toBe(302);

      for (const [res, bytes] of [
        [await fetchAs(null, `${unsigned(open.id)}?download=1`), open.bytes],
        [await fetchAs(null, `${signed(closed.id)}&download=1`), closed.bytes],
        [await fetchAs(null, `${compat}?download=1`), open.bytes],
      ] as const) {
        expect(res.statusCode, res.body).toBe(200);
        expect(res.rawPayload.equals(bytes)).toBe(true);
        expect(String(res.headers["content-disposition"])).toMatch(/^attachment; /);
      }
    } finally {
      delete process.env.UPLOADS_PUBLIC_BASE_URL;
      resetConfig();
      resetUploadStore();
    }
  });

  /**
   * SVG is never handed to the store's own origin (OSO-464)
   *
   * `hardenedHeaders` on a 302 is theatre: the browser reads it, follows the
   * redirect, and gets `image/svg+xml` from the CDN or the presigned URL with
   * neither `nosniff` nor the sandbox CSP — and an SVG opened as a top-level
   * document runs its own `<script>`. Both arms are asserted, because both
   * were wrong and one of them (presign) is the DEFAULT.
   */
  it("streams an SVG instead of 302ing it to the CDN, hardened", async () => {
    process.env.UPLOADS_PUBLIC_BASE_URL = "https://cdn.theta.dk";
    resetConfig();
    resetUploadStore();
    try {
      const svg = await seedUpload({
        bytes: Buffer.from(
          '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
        ),
        extension: "svg",
        contentType: "image/svg+xml",
      });
      const postId = await createPost({
        groupId: publicGroup.id,
        authorId: owner.id,
        bodyRaw: "offentligt",
      });
      await admin`
        INSERT INTO post_attachments (post_id, upload_id, position, kind)
        VALUES (${postId}, ${svg.id}, 0, 'image')`;

      const res = await fetchAs(null, unsigned(svg.id));
      expect(res.statusCode, res.body).toBe(200);
      expect(res.headers["x-content-type-options"]).toBe("nosniff");
      expect(String(res.headers["content-security-policy"])).toContain("sandbox");
      expect(res.rawPayload.equals(svg.bytes)).toBe(true);

      // A PNG in the same group still takes the redirect: the guard is about
      // active content, not about turning the CDN off.
      const png = await seedUpload();
      await admin`
        INSERT INTO post_attachments (post_id, upload_id, position, kind)
        VALUES (${postId}, ${png.id}, 1, 'image')`;
      expect((await fetchAs(null, unsigned(png.id))).statusCode).toBe(302);
    } finally {
      delete process.env.UPLOADS_PUBLIC_BASE_URL;
      resetConfig();
      resetUploadStore();
    }
  });

  it("streams a protected SVG instead of presigning it, hardened", async () => {
    process.env.MEDIA_PROTECTED_DELIVERY = "presign";
    resetConfig();

    const svg = await seedUpload({
      userId: owner.id,
      bytes: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
      extension: "svg",
      contentType: "image/svg+xml",
    });
    const res = await fetchAs(null, signed(svg.id));

    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(String(res.headers["content-security-policy"])).toContain("sandbox");
    expect(presignedHits).not.toContain(originalKey(svg.sha1, "svg"));
  });

  it("renders a variant into the object store before redirecting to it", async () => {
    const upload = await seedUpload({ userId: owner.id, bytes: await pngBytes(600, 400) });
    const key = variantKey(upload.sha1, 512, "png");
    expect(objects.has(key)).toBe(false);

    // `grid` is the WIRE rendition whose variant is `card` (512 px) — the map
    // lives in `sign-url.ts#RENDITION_VARIANTS` and nowhere else.
    const res = await fetchAs(null, signed(upload.id, "grid"));
    expect(res.statusCode, res.body).toBe(302);
    // The object exists BEFORE the browser is pointed at it — a redirect to a
    // key that is not there yet is a broken image, not a slow one.
    expect(objects.has(key)).toBe(true);
    expect((await sharp(objects.get(key)!.body).metadata()).width).toBe(512);
  });
});

// the cache policy

describe("cache headers", () => {
  /**
   * The one invariant a reviewer would otherwise have to grep for: a PROTECTED
   * response must never be marked `public`, or the first shared cache in front
   * of this service undoes the whole feature.
   */
  it("never marks a protected response public", () => {
    expect(IMMUTABLE_PUBLIC).toMatch(/^public,/);
    expect(PRIVATE_CACHE).toMatch(/^private,/);
    expect(PRIVATE_CACHE).not.toContain("public");
  });
});

// the stored-URL relocation (audit §2) ------

describe("relocating a stored /theta/media string onto the v1 builder", () => {
  /**
   * WHY THIS EXISTS AT ALL
   * Every other `/api/v1` media URL is built from an upload id the serializer
   * holds. THREE ARE NOT: `reactions.custom_emoji_url`,
   * `message_reactions.custom_emoji_url` and
   * `user_emoji_frequencies.custom_emoji_url` are COLUMNS, written by
   * `mediaUrl()` at reaction time, with no upload id beside them. Repointing
   * the writer would not help — every row already written, including every
   * migrated one, keeps the prefix §2.14 deletes.
   *
   * So the string is parsed back to the row it names and rebuilt. These are the
   * pure-function halves; `test/api-v1-media-urls.test.ts` proves the wire.
   */
  const NOBODY_PUBLIC: ReadonlySet<number> = new Set<number>();
  const ALL_PUBLIC: ReadonlySet<number> = new Set([7, 8]);

  it("reads the row and the RENDITION out of the stored string", () => {
    expect(legacyMediaRef("/theta/media/7")).toEqual({ id: 7, rendition: "full" });
    expect(legacyMediaRef("/theta/media/7/thumb")).toEqual({
      id: 7,
      rendition: "thumb",
    });
    // The wire says `grid`; the store says `card`. `RENDITION_VARIANTS` is the
    // only place that knows, and this reads it back rather than restating it.
    expect(legacyMediaRef("/theta/media/7/card")).toEqual({
      id: 7,
      rendition: "grid",
    });
  });

  it("answers null for a variant with no WIRE name, rather than guessing one", () => {
    // `s48` is a real, servable variant with no `Rendition` — the avatar
    // family. A credential cannot be minted for a rendition the closed wire
    // vocabulary cannot name, so this refuses instead of signing `full`.
    expect(legacyMediaRef("/theta/media/7/s48")).toBeNull();
    expect(renditionForVariant("s48")).toBeNull();
    expect(renditionForVariant("card")).toBe("grid");
  });

  it("answers null for anything that is not a media URL", () => {
    expect(legacyMediaRef(null)).toBeNull();
    expect(legacyMediaRef("")).toBeNull();
    expect(legacyMediaRef("https://cdn.example.test/emoji/hjerte.png")).toBeNull();
    expect(legacyMediaRef("/uploads/default/original/1X/abc.png")).toBeNull();
    expect(legacyMediaRef("/theta/media/notanumber")).toBeNull();
  });

  it("rebuilds a PUBLIC id unsigned and a PROTECTED id signed", () => {
    expect(relocateEmojiUrl("/theta/media/7", ALL_PUBLIC)).toBe(
      "/api/v1/media/7/emoji",
    );
    const signed = relocateEmojiUrl("/theta/media/7", NOBODY_PUBLIC)!;
    expect(signed.startsWith("/api/v1/media/7/emoji?")).toBe(true);
    expect(signed).toMatch(/\?exp=\d+&sig=k[0-9]+\.[A-Za-z0-9_-]+$/);
  });

  it("serves a stored emoji at the 128 px thumb, unless the string names a variant", () => {
    // Every stored string is the bare `/theta/media/<id>` today; that is the
    // original, and an emoji is never drawn big enough to want it.
    expect(relocateEmojiUrl("/theta/media/7", ALL_PUBLIC)).toBe("/api/v1/media/7/emoji");
    expect(relocateEmojiUrl("/theta/media/8/card", ALL_PUBLIC)).toBe("/api/v1/media/8/card");
  });

  /**
   * THE FAIL-SAFE DIRECTION, stated as a test. An id the tier set has no
   * answer for is PROTECTED and gets signed: a wrong "public" is a leak, a
   * wrong "protected" is a signature nobody needed. There is no input to this
   * function that produces the first.
   */
  it("signs an id the tier set says nothing about", () => {
    expect(relocateEmojiUrl("/theta/media/999", ALL_PUBLIC)).toMatch(/sig=/);
  });

  it("passes a non-media string through and keeps null null", () => {
    expect(relocateEmojiUrl(null, ALL_PUBLIC)).toBeNull();
    expect(relocateEmojiUrl("https://cdn.example.test/e.png", ALL_PUBLIC)).toBe(
      "https://cdn.example.test/e.png",
    );
  });

  it("collects every id a batch of stored strings names, and only those", () => {
    expect(
      legacyMediaIds([
        "/theta/media/7",
        "/theta/media/8/card",
        null,
        "https://cdn.example.test/e.png",
        "/theta/media/7",
      ]),
    ).toEqual([7, 8, 7]);
  });

  /**
   * THE EMOJI INSIDE A POST BODY (OSO-431)
   * `posts.body_html` is the fourth place a `/theta/media` string is STORED,
   * and it is the only one that is attacker-adjacent: the author wrote the
   * text it was cooked from. So the two properties below are one property
   * seen from both ends — the renderer's own `<img>` is relocated, and
   * anything an author could have produced is not, because relocating it
   * MINTS A SIGNATURE for the id it names.
   */
  it("relocates the emoji <img> the renderer wrote, signed", () => {
    const out = relocateEmojiHtml(
      '<p>hej <img src="/theta/media/42" class="theta-emoji" alt=":brosten:"' +
        ' title=":brosten:" /></p>',
    );
    expect(out).toMatch(
      /<img src="\/api\/v1\/media\/42\/emoji\?exp=\d+&sig=k[0-9]+\.[A-Za-z0-9_-]+" class="theta-emoji"/,
    );
    // The separator stays a RAW `&`, or `MEDIA_URL_PATTERN` cannot find the
    // credential in the serialized document to redact it (src/http/state.ts).
    expect(out).not.toContain("&amp;sig=");
    // Everything else about the tag survives untouched.
    expect(out).toContain('alt=":brosten:" title=":brosten:"');
  });

  it("REFUSES to sign a /theta/media address an author could have written", () => {
    // `![x](/theta/media/9)` is markdown any member may type, and it cooks to
    // an <img> with no class. Signing it would hand out a credential for an
    // arbitrary upload id — a DM attachment, a secret group's file.
    const forged = '<p><img src="/theta/media/9" alt="x" /></p>';
    expect(relocateEmojiHtml(forged)).toBe(forged);
  });

  it("leaves a body with no emoji, and a null body, exactly as they are", () => {
    expect(relocateEmojiHtml("<p>ingen emoji her</p>")).toBe("<p>ingen emoji her</p>");
    expect(relocateEmojiHtml(null)).toBeNull();
    // A `theta-emoji` tag whose src names no upload row is not a media URL and
    // is passed through rather than blanked.
    const legacy = '<img src="https://cdn.example.test/e.png" class="theta-emoji" />';
    expect(relocateEmojiHtml(legacy)).toBe(legacy);
  });
});

describe("displayRendition (OSO-922)", () => {
  it("caps a photo at 2048 px", () => {
    expect(displayRendition("jpg", 4032, 3024)).toBe("display");
    expect(displayRendition("jpg", 4032, 2268), "16:9 landscape").toBe("display");
    expect(displayRendition("jpg", 8000, 2000), "panorama").toBe("display");
  });

  it("keeps the original where the capped copy would be worse", () => {
    // 1179x2556 capped to 945 px wide — less than a 1290 px phone screen draws it.
    expect(displayRendition("png", 1179, 2556)).toBe("full");
    expect(displayRendition("jpg", 3024, 5376), "9:16 portrait").toBe("full");
    expect(displayRendition("gif", 4000, 3000), "may be animated").toBe("full");
    expect(displayRendition("webp", 4000, 3000), "may be animated").toBe("full");
    expect(displayRendition("jpg", null, null), "size unknown").toBe("full");
  });
});
