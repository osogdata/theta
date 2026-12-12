import { createHash } from "node:crypto";
import sharp from "sharp";
import type { Metadata, OutputInfo, Sharp } from "sharp";
import { config } from "../../config.ts";
import {
  contentTypeForExtension,
  extensionOf,
  IMAGE_EXTENSIONS,
  RASTER_EXTENSIONS,
  VIDEO_EXTENSIONS,
} from "../../lib/mime.ts";
import { t } from "../../lib/i18n.ts";
import { EMOJI_SIZE, variantSize } from "../media/variants.ts";
import uploadMessages from "../../messages/uploads.ts";

/**
 * VALIDATION AND HYGIENE — the part Discourse used to do for us
 *
 * `UploadCreator` did all of this before a byte reached the database, and none
 * of it came across with the data. Everything below therefore has a named
 * source in the old system or a named reason:
 *
 *   extension allowlist   `SiteSetting.authorized_extensions`, set by
 *                         `discourse-plugin/plugin.rb:70` and read back off
 *                         the live instance. Config, not a constant.
 *   size limits           `max_image_size_kb` / `max_attachment_size_kb`, both
 *                         10240 on the live instance — the image one still is,
 *                         the attachment one is 100 MB since OSO-700 — plus a
 *                         THIRD class the old system had no concept of: video
 *                         (`UPLOADS_MAX_VIDEO_SIZE_KB`, 100 MB).
 *   megapixel guard       `max_image_megapixels`, 40 on the live instance.
 *                         This is the decompression-bomb defence: the check
 *                         reads the HEADER's declared dimensions and refuses
 *                         before anything allocates a framebuffer, so a 2 KB
 *                         PNG claiming 100000x100000 costs us a header parse
 *                         and not 40 GB of RSS.
 *   EXIF stripping        `UploadCreator#fix_image_orientation!` +
 *                         `ImageOptim`. Phone photos carry GPS coordinates;
 *                         re-serving them is a privacy leak with no upside.
 *   dimension cap         OFF by default — see UPLOADS_MAX_IMAGE_DIMENSION.
 *
 * sharp does the raster work. It installs cleanly on this host (libvips
 * 8.18.3, prebuilt binary, no compiler) and is the only hard native dependency
 * the backend has gained.
 *
 * SVG IS NOT DECODED. sharp CAN rasterize it, through librsvg, which is a
 * large XML/CSS/font attack surface to point at an anonymous byte string for
 * no benefit — we do not need an SVG's pixel dimensions. SVGs are size-checked
 * and stored verbatim; the XSS risk of serving one on our own origin is
 * handled at SERVE time by the response headers, not here. See quirk U3.
 */

export interface PreparedUpload {
  /** The bytes to store — re-encoded when metadata had to come off. */
  bytes: Buffer;
  sha1: string;
  /** Lowercased, allowlisted, and possibly CHANGED (heic -> jpg). */
  extension: string;
  contentType: string | null;
  /** The name as stored, sanitised. Never a path. */
  filename: string;
  width: number | null;
  height: number | null;
  /** True when this is something the thumbnail pipeline can resize. */
  raster: boolean;
}

/**
 * WHY AN UPLOAD WAS REFUSED, in the vocabulary the STATUS CODE needs.
 *
 * `/theta`'s upload endpoint answered 422 for all three, which is what §1.5
 * changes: an oversized file is `413 payloadTooLarge` and a disallowed
 * extension is `415 unsupportedMediaType`. Those are different facts to a
 * client — one says "try a smaller file", one says "this kind of file is never
 * accepted here" — and a shared 422 makes them indistinguishable without
 * parsing a Danish sentence.
 *
 * The reason is a FIELD rather than three subclasses because the one consumer
 * that does not care (`/theta`, which keeps its 422) should not have to know
 * the taxonomy exists.
 */
export type UploadRejectionReason =
  /** Over the size limit for its class (image / video / attachment). */
  | "tooLarge"
  /** Not in `UPLOADS_AUTHORIZED_EXTENSIONS`, or has no extension at all. */
  | "unsupportedType"
  /** Schema-valid but unusable: empty, corrupt, or a decompression bomb. */
  | "unprocessable";

/** A refusal the member is meant to read. `errors` on the wire, in Danish. */
export class UploadRejected extends Error {
  readonly reason: UploadRejectionReason;

  constructor(message: string, reason: UploadRejectionReason = "unprocessable") {
    super(message);
    this.name = "UploadRejected";
    this.reason = reason;
  }
}

const KB = 1024;

/**
 * Validate, normalise and hash one uploaded file.
 *
 * Throws `UploadRejected` with a Danish message for anything a member can fix
 * (wrong type, too big, corrupt image). Anything else is a real fault and
 * propagates as a 500.
 */
export async function prepareUpload(input: {
  filename: string;
  bytes: Buffer;
}): Promise<PreparedUpload> {
  const cfg = config();
  const filename = sanitiseFilename(input.filename);

  const extension = extensionOf(filename);
  if (!extension) {
    throw new UploadRejected(
      t(uploadMessages).noExtension,
      "unsupportedType",
    );
  }
  if (!cfg.uploadsAuthorizedExtensions.has(extension)) {
    throw new UploadRejected(
      t(uploadMessages).extensionNotAllowed(extension),
      "unsupportedType",
    );
  }

  // Three classes, three limits. Video is its own because an unbounded phone
  // video is nothing like a 10 MB photo — spec §6.1 ruling 6.
  const limitKb = IMAGE_EXTENSIONS.has(extension)
    ? cfg.UPLOADS_MAX_IMAGE_SIZE_KB
    : VIDEO_EXTENSIONS.has(extension)
      ? cfg.UPLOADS_MAX_VIDEO_SIZE_KB
      : cfg.UPLOADS_MAX_ATTACHMENT_SIZE_KB;
  if (input.bytes.byteLength > limitKb * KB) {
    throw new UploadRejected(
      t(uploadMessages).fileTooLarge(Math.floor(limitKb / KB)),
      "tooLarge",
    );
  }
  if (input.bytes.byteLength === 0) {
    throw new UploadRejected(t(uploadMessages).fileEmpty);
  }

  if (!RASTER_EXTENSIONS.has(extension)) {
    return {
      bytes: input.bytes,
      sha1: sha1Of(input.bytes),
      extension,
      contentType: contentTypeForExtension(extension),
      filename,
      width: null,
      height: null,
      raster: false,
    };
  }

  return await prepareRaster(input.bytes, filename, extension, cfg);
}

async function prepareRaster(
  bytes: Buffer,
  filename: string,
  extension: string,
  cfg: ReturnType<typeof config>,
): Promise<PreparedUpload> {
  let meta: Metadata;
  try {
    meta = await sharp(bytes, { animated: true, limitInputPixels: false }).metadata();
  } catch {
    throw new UploadRejected(t(uploadMessages).imageUnreadable);
  }

  const width = meta.width ?? null;
  const height = meta.height ?? null;
  if (!width || !height) {
    throw new UploadRejected(t(uploadMessages).imageUnreadable);
  }

  /**
   * THE BOMB GUARD. `pageHeight` is the height of ONE frame of an animation;
   * `height` is every frame stacked, which is the real decode cost, so the
   * product below is the true pixel count for animated GIF/WebP too.
   *
   * `limitInputPixels: false` above is not a hole — metadata() parses the
   * header only. Every call that actually DECODES passes the limit (below),
   * and this check runs before any of them.
   */
  const megapixels = (width * height) / 1_000_000;
  if (megapixels > cfg.UPLOADS_MAX_IMAGE_MEGAPIXELS) {
    throw new UploadRejected(
      t(uploadMessages).imageTooManyPixels(
        megapixels.toFixed(1),
        cfg.UPLOADS_MAX_IMAGE_MEGAPIXELS,
      ),
      // A pixel count, not a byte count — but it is still "too big", and 413
      // is the status a client can act on. A 2 KB PNG claiming 100000x100000
      // is refused here on its HEADER, before anything allocates.
      "tooLarge",
    );
  }

  const limitInputPixels = Math.ceil(cfg.UPLOADS_MAX_IMAGE_MEGAPIXELS * 1_000_000);

  // HEIC/HEIF are in the allowlist and NO BROWSER RENDERS THEM. Discourse
  // converted them to jpeg on the way in for the same reason; a stored .heic
  // is a broken <img> for every member. Divergence logged as quirk U4.
  const toJpeg = extension === "heic" || extension === "heif";

  const cap = cfg.UPLOADS_MAX_IMAGE_DIMENSION;
  const oversized = cap > 0 && Math.max(width, pageHeightOf(meta, height)) > cap;

  // `comments` are PNG text chunks, where some tools (ImageMagick's
  // "Raw profile type exif") put a photo's EXIF, GPS included.
  const hasMetadata = Boolean(
    meta.exif || meta.icc || meta.iptc || meta.xmp || meta.comments?.length ||
      (meta.orientation ?? 1) !== 1,
  );

  // Store the ORIGINAL BYTES unless something actually has to change. A
  // re-encode is lossy for jpeg and changes the sha1, so it is not free and is
  // not done "just in case".
  if (!toJpeg && !oversized && !hasMetadata) {
    return {
      bytes,
      sha1: sha1Of(bytes),
      extension,
      contentType: contentTypeForExtension(extension),
      filename,
      width,
      height: pageHeightOf(meta, height),
      raster: true,
    };
  }

  const animated = (meta.pages ?? 1) > 1;
  let pipeline = sharp(bytes, { animated, limitInputPixels });

  // `.rotate()` with no argument BAKES the EXIF orientation into the pixels;
  // without it, stripping the tag turns every portrait phone photo sideways.
  pipeline = pipeline.rotate();
  if (oversized) {
    pipeline = pipeline.resize({ width: cap, height: cap, fit: "inside", withoutEnlargement: true });
  }

  const outExtension = toJpeg ? "jpg" : extension;
  pipeline = encodeAs(pipeline, outExtension, meta.isPalette === true);

  let out: { data: Buffer; info: OutputInfo };
  try {
    out = await pipeline.toBuffer({ resolveWithObject: true });
  } catch {
    throw new UploadRejected(t(uploadMessages).imageUnprocessable);
  }

  // sharp writes no metadata unless asked, so the EXIF (GPS included), the
  // IPTC and the XMP are gone by construction rather than by a scrub pass.
  return {
    bytes: out.data,
    sha1: sha1Of(out.data),
    extension: outExtension,
    contentType: contentTypeForExtension(outExtension),
    filename: toJpeg ? swapExtension(filename, "jpg") : filename,
    width: out.info.width,
    height: animated ? out.info.height / (meta.pages ?? 1) : out.info.height,
    raster: true,
  };
}

/** One frame's height for an animation, the whole thing otherwise. */
function pageHeightOf(meta: Metadata, height: number): number {
  return meta.pageHeight ?? height;
}

/**
 * TWO ENCODERS, AND WHY THEY ARE NOT THE SAME ONE
 *
 * `encodeAs` is the UPLOAD path (`prepareRaster`). It runs because metadata had
 * to come off, or because HEIC does not render, or because the image was over
 * the dimension cap — never because anybody asked for a smaller file. It is
 * re-encoding the member's own image at full resolution and the settings are
 * chosen to be visually lossless. THIS IS THE ONE THAT MUST NOT GET CHEAPER.
 *
 * `encodeVariantAs` is `renderVariant`, and it encodes a rendition that has
 * ALREADY been downscaled — a 128 px feed thumbnail, a 512 px card, a 48 px
 * avatar, a 2048 px cover. q92 exists to preserve detail that the resize just
 * threw away, so
 * paying for it there buys nothing: it is the same picture, stored and served
 * two to three times heavier, on exactly the images that appear in every feed
 * card and every avatar.
 *
 * `full` is NOT affected by any of this. It is the original bytes and never
 * reaches either encoder from the serving path — `deliverMedia` only calls
 * `renderVariant` when `keyFor` returned a non-null size (see `serve.ts`), so
 * a download link still gets the bytes that were uploaded.
 *
 * Neither encoder changes FORMAT. That is deliberate and it is load-bearing:
 * `ensureVariant` stores the rendition under the original's `contentType` and
 * `deliverMedia` serves the original's `contentType` for every variant, so a
 * variant that changed format would be served under a lying `Content-Type`.
 * A format change is a different slice; see `theta-internal/port/media-pipeline.md` §2.2.
 *
 * Existing stored variants keep their old bytes at their old keys — the key is
 * `(sha1, size)` and the ETag is `<sha1>-<size>`; neither claims to describe an
 * encoder. Nothing needs invalidating, and nothing gets it.
 */

/**
 * Re-encode in the SAME format the member uploaded. Quality settings are
 * chosen to be visually lossless rather than small: this pipeline runs because
 * metadata had to come off, not because we were asked to compress anything.
 */
function encodeAs(pipeline: Sharp, extension: string, isPalette = false): Sharp {
  switch (extension) {
    case "jpg":
    case "jpeg":
      return pipeline.jpeg({ quality: 92, mozjpeg: true });
    case "png":
      // A palette PNG stays one: re-encoded as truecolor it grew by a third.
      return pipeline.png({ compressionLevel: 9, palette: isPalette });
    case "webp":
      return pipeline.webp({ quality: 92 });
    case "avif":
      return pipeline.avif({ quality: 65 });
    case "gif":
      return pipeline.gif();
    default:
      return pipeline;
  }
}

/**
 * THE LARGEST RENDITION THAT GETS QUANTIZED TO A 256-COLOUR PALETTE.
 *
 * `palette: true` is where the PNG saving actually is, and it is the ONE
 * setting in this file that can make an image look worse — so it is gated on
 * the only thing that predicts whether it pays: how big the rendition is.
 *
 * Measured (six photographic sources — five photos, one dense illustration —
 * decoded and re-encoded as PNG, plus a synthetic smooth gradient the shape of
 * a group cover; each rendered at every allowed size, palette on vs off, SSIM
 * on the luma channel):
 *
 *      size   bytes vs no-palette   SSIM (min / mean)
 *        24   +11.5% mean           0.9969 / 0.9993
 *        48   -38.5%                0.9887 / 0.9957
 *       128   -64.1%                0.9765 / 0.9916
 *       512   -63.7%                0.9685 / 0.9846
 *      2048   -42.3% mean, but      0.9624 / 0.9769
 *             +109.8% on the gradient
 *
 * Two facts decide the threshold, and both of them are about 2048:
 *
 *   * IT STOPS PAYING. Dithering (sharp's default `dither: 1.0`) is what keeps
 *     quantization from banding — and it does; nothing in the corpus banded at
 *     any size. But dither is high-frequency noise, and high-frequency noise is
 *     exactly what PNG's row filters cannot compress. On a smooth cover the
 *     palette file is TWICE the size of the 24-bit one. The setting exists to
 *     save bytes and at cover size it can cost them.
 *   * IT STOPS BEING FREE. SSIM falls monotonically with the rendition: at
 *     avatar sizes the two encodes are indistinguishable (>= 0.988), at 512 a
 *     1:1 A/B still shows nothing, and by 2048 the worst case is 0.962 — dither
 *     grain over a smooth ramp, on the surface that is painted full-bleed
 *     across a group header. A cover is the largest thing we render and the one
 *     a member looks at longest.
 *
 * So: quantize a THUMBNAIL, never a COVER. 512 is the last size where the byte
 * win is unconditional and the difference is not there to be seen.
 *
 * (Palette costs a few hundred bytes at 24 px, where the palette table cannot
 * be amortized. That is real and it is left alone — a second threshold to
 * recover ~200 bytes on the smallest object we serve is not worth the line.)
 */
const PALETTE_MAX_SIZE = 512;

/**
 * Re-encode a DOWNSCALED rendition in the same format. Same formats as
 * `encodeAs`, cheaper settings — see the note above the two of them.
 *
 * `size` is the rendition's longest edge, and only the `png` arm reads it —
 * see `PALETTE_MAX_SIZE`.
 *
 * `gif` stays as it is: there is no quality knob to turn on it.
 */
function encodeVariantAs(pipeline: Sharp, extension: string, size: number): Sharp {
  switch (extension) {
    case "jpg":
    case "jpeg":
      return pipeline.jpeg({ quality: 80, mozjpeg: true, chromaSubsampling: "4:2:0" });
    case "png":
      return pipeline.png({
        compressionLevel: 9,
        // Not an emoji: it was served as the lossless original until it got
        // its own rendition, and a 256-colour palette bands its soft edges.
        palette: size <= PALETTE_MAX_SIZE && size !== EMOJI_SIZE,
      });
    case "webp":
      return pipeline.webp({ quality: 80 });
    case "avif":
      return pipeline.avif({ quality: 55 });
    case "gif":
      return pipeline.gif();
    default:
      return pipeline;
  }
}

/**
 * A derived rendition: the longest edge scaled to `size`, never enlarged.
 *
 * Used by the avatar route (`/user_avatar/{size}/{id}.png`), by the feed's
 * gallery thumbnails and — since the `cover` variant — by every group, profile
 * and event cover. Always returns the SAME format it was given, so a
 * transparent PNG avatar stays transparent.
 */
export async function renderVariant(
  bytes: Buffer,
  extension: string,
  size: number,
): Promise<Buffer> {
  const cfg = config();
  const limitInputPixels = Math.ceil(cfg.UPLOADS_MAX_IMAGE_MEGAPIXELS * 1_000_000);
  return await encodeVariantAs(
    sharp(bytes, {
      animated: await keepsAnimation(bytes, size, limitInputPixels),
      limitInputPixels,
    }).resize({ width: size, height: size, fit: "inside", withoutEnlargement: true }),
    extension,
    size,
  ).toBuffer();
}

/**
 * Two variants keep an animation. The 512 px `card` (OSO-1421) is
 * `renditions.grid`, which the web draws even a lone GIF in a message from, so
 * a single frame froze every GIF there. The 144 px `emoji` is what every
 * custom emoji is served at, and a frozen animated emoji is a broken one.
 * Every other variant is one frame: a 48px animated avatar is a lot of frames
 * for a 48px box. A still image is one page either way.
 *
 * AND ONLY WHEN THE WHOLE ANIMATION FITS THE PIXEL LIMIT. With `animated`,
 * sharp counts `limitInputPixels` against every frame stacked, not one. A
 * pre-port upload never went through `prepareUpload`'s check, so a 150-frame
 * 600 x 600 GIF (54 MP stacked) would throw here instead of rendering. It
 * gets its first frame, which is what it got before it was animated at all.
 */
async function keepsAnimation(bytes: Buffer, size: number, limitInputPixels: number): Promise<boolean> {
  if (size !== variantSize("card") && size !== EMOJI_SIZE) return false;
  const meta = await sharp(bytes, { animated: true, limitInputPixels: false }).metadata();
  const pages = meta.pages ?? 1;
  if (pages <= 1) return false;
  const frame = (meta.width ?? 0) * (meta.pageHeight ?? meta.height ?? 0);
  return frame * pages <= limitInputPixels;
}

/**
 * A COVER'S SQUARE (OSO-1429): the largest square the picture holds, slid
 * `at` percent (0-100) along its longer side, then scaled to `side` px. One
 * frame, never enlarged past what the slice has. The original's pixels are
 * already upright (`prepareUpload` bakes the EXIF orientation in), so the
 * stored width and height are the ones to cut from.
 */
export async function renderSquare(
  bytes: Buffer,
  extension: string,
  side: number,
  at: number,
): Promise<Buffer> {
  const cfg = config();
  const options = { limitInputPixels: Math.ceil(cfg.UPLOADS_MAX_IMAGE_MEGAPIXELS * 1_000_000) };
  const { width = 0, height = 0 } = await sharp(bytes, options).metadata();
  const edge = Math.min(width, height);
  const shift = Math.round(((Math.max(width, height) - edge) * Math.min(100, Math.max(0, at))) / 100);
  return await encodeVariantAs(
    sharp(bytes, options)
      .extract({
        left: width > height ? shift : 0,
        top: height > width ? shift : 0,
        width: edge,
        height: edge,
      })
      .resize({ width: side, height: side, fit: "cover", withoutEnlargement: true }),
    extension,
    side,
  ).toBuffer();
}

export function sha1Of(bytes: Buffer): string {
  return createHash("sha1").update(bytes).digest("hex");
}

/**
 * A filename safe to store and to echo back.
 *
 * `original_filename` is rendered as the chip label on a file attachment
 * (`next-app/lib/postRaw.ts#nameOf`) and goes into the markdown alt text, so it
 * reaches a browser. It never addresses anything — the storage key is the
 * sha1 — so this only has to stop path segments, control characters and
 * absurd lengths.
 */
export function sanitiseFilename(raw: string): string {
  const base = (raw.split(/[/\\]/).pop() ?? raw)
    // Control characters, including NUL — a filename is echoed back to a
    // browser and written into markdown alt text.
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim();
  const cleaned = base === "" || base === "." || base === ".." ? "fil" : base;
  return cleaned.length > 255 ? cleaned.slice(-255) : cleaned;
}

function swapExtension(filename: string, extension: string): string {
  const dot = filename.lastIndexOf(".");
  return `${dot > 0 ? filename.slice(0, dot) : filename}.${extension}`;
}
