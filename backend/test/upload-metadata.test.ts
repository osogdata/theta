import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { prepareUpload } from "../src/modules/uploads/hygiene.ts";

/**
 * A phone photo says where it was taken. What we store, and so what the media
 * route and the CDN serve, must not.
 */

const GPS = {
  IFD0: { Make: "Phone" },
  IFD3: {
    GPSLatitudeRef: "N",
    GPSLatitude: "55/1 40/1 3400/100",
    GPSLongitudeRef: "E",
    GPSLongitude: "12/1 34/1 600/100",
  },
};

const red = () =>
  sharp({ create: { width: 64, height: 48, channels: 3, background: "#c33" } });

function crc32(bytes: Buffer): number {
  let c = ~0;
  for (const b of bytes) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return ~c >>> 0;
}

/** A PNG with one `tEXt` chunk after IHDR, the way ImageMagick keeps EXIF. */
function withTextChunk(png: Buffer, keyword: string, text: string): Buffer {
  const body = Buffer.concat([Buffer.from("tEXt"), Buffer.from(`${keyword}\0${text}`, "latin1")]);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(body.length - 4);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  // 8-byte signature + IHDR (4 length + 4 type + 13 data + 4 crc) = 33.
  return Buffer.concat([png.subarray(0, 33), len, body, crc, png.subarray(33)]);
}

describe("location metadata never reaches the stored file", () => {
  for (const ext of ["jpg", "png", "webp", "avif"] as const) {
    it(`strips EXIF GPS from a ${ext}`, async () => {
      const bytes = await red().toFormat(ext === "jpg" ? "jpeg" : ext).withExif(GPS).toBuffer();
      expect((await sharp(bytes).metadata()).exif).toBeDefined();

      const out = await prepareUpload({ filename: `photo.${ext}`, bytes });

      const meta = await sharp(out.bytes).metadata();
      expect(meta.exif).toBeUndefined();
      expect(meta.xmp).toBeUndefined();
    });
  }

  it("strips a PNG text chunk carrying EXIF, which sharp does not call exif", async () => {
    const bytes = withTextChunk(
      await red().png().toBuffer(),
      "Raw profile type exif",
      "GPSLatitude 55.6761",
    );
    expect((await sharp(bytes).metadata()).comments).toHaveLength(1);

    const out = await prepareUpload({ filename: "screenshot.png", bytes });

    expect((await sharp(out.bytes).metadata()).comments).toBeUndefined();
    expect(out.bytes.includes("55.6761")).toBe(false);
  });

  it("keeps a palette PNG a palette PNG when the text chunk comes off", async () => {
    const palette = await red().png({ palette: true }).toBuffer();
    expect((await sharp(palette).metadata()).isPalette).toBe(true);
    const bytes = withTextChunk(palette, "Software", "an editor");

    const out = await prepareUpload({ filename: "icon.png", bytes });

    expect(out.bytes.equals(bytes)).toBe(false);
    expect((await sharp(out.bytes).metadata()).isPalette).toBe(true);
  });

  it("still stores a clean PNG byte for byte", async () => {
    const bytes = await red().png().toBuffer();
    const out = await prepareUpload({ filename: "clean.png", bytes });
    expect(out.bytes.equals(bytes)).toBe(true);
  });
});
