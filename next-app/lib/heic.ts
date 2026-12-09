/**
 * AN IPHONE PHOTO, MADE INTO ONE THE BROWSER AND THE SERVER CAN READ (OSO-1759).
 *
 * iPhones save photos as HEIC. Only Safari can show one, and the server's
 * image library cannot read it at all, so a HEIC photo used to leave the
 * crop window blank in every other browser and was refused on upload with
 * "Billedet kunne ikke behandles". Converted here, in the browser, to JPEG.
 *
 * The decoder (libheif, ~3 MB) is imported only when a HEIC file is picked.
 * Everything else is handed back untouched.
 */

const HEIC_NAME = /\.hei[cf]$/i;

export function isHeicFile(file: File): boolean {
  return /^image\/hei[cf](-sequence)?$/i.test(file.type) || HEIC_NAME.test(file.name);
}

/** The same file, or a JPEG of it when it is HEIC. Rejects when it cannot be decoded. */
export async function browserReadableImage(file: File): Promise<File> {
  if (!isHeicFile(file)) return file;
  const { heicTo } = await import("heic-to/next");
  const jpeg = await heicTo({ blob: file, type: "image/jpeg", quality: 0.92 });
  return new File([jpeg], `${file.name.replace(HEIC_NAME, "") || "billede"}.jpg`, {
    type: "image/jpeg",
    lastModified: file.lastModified,
  });
}

/**
 * An object URL for a picked picture, for the crop window. A HEIC photo that
 * cannot be converted keeps its own URL, so the crop window says it cannot
 * open it rather than nothing happening at all.
 */
export async function pickedImageUrl(file: File): Promise<string> {
  try {
    return URL.createObjectURL(await browserReadableImage(file));
  } catch {
    return URL.createObjectURL(file);
  }
}
