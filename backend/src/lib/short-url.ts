/**
 * `upload://` short URLs — one implementation, one alphabet.
 *
 * Discourse addresses an upload from inside a post body as
 * `upload://<base62>.<ext>`, where `<base62>` is the upload's sha1 read as a
 * 160-bit integer and re-written in base 62 (`Upload#short_url`,
 * `lib/base62.rb`). The composer still produces those tokens
 * (`next-app/lib/postRaw.ts#attachmentMarkdown`) and every migrated post body
 * contained them, so the scheme has to survive the port even though nothing
 * new depends on it.
 *
 * The alphabet is `0-9a-zA-Z`: digits, then lowercase, then uppercase. That is
 * not a stylistic detail — the port shipped TWO copies of this function with
 * two DIFFERENT alphabets:
 *
 *   src/etl/transform/body.ts      0-9 a-z A-Z   (correct)
 *   src/modules/content/legacy.ts  0-9 A-Z a-z   (wrong)
 *
 * (The ETL is deleted — the cutover ran; it is in the private pre-release
 * history, see CONVENTIONS.md → Layout. The correct alphabet lives HERE now, and the
 * four real token/sha1 pairs from the live corpus that pinned it — plus the
 * `upload://f.png` vector that the wrong table got away with — are in
 * `test/content-legacy.test.ts`.)
 *
 * The wrong one passed its own tests because they encoded AND decoded with the
 * same wrong alphabet, so the round-trip was self-consistent — and it decodes a
 * real Discourse token to a plausible 40-character hex string that matches no
 * upload. Every attachment on an edited legacy post would have silently
 * vanished. Both call sites now import this file; there is no second alphabet
 * left to disagree with.
 */

/** Discourse's `Base62::KEY`, verbatim. */
export const BASE62 =
  "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** How many hex characters a sha1 has. A shorter decode is zero-padded to it. */
const SHA1_HEX_LENGTH = 40;

/**
 * `<base62>` or `<base62>.<ext>` -> the upload's sha1 hex, or null.
 *
 * Returns null rather than guessing at anything that does not decode to at
 * most 40 hex characters: a wrong sha1 here would attach somebody else's file.
 */
export function sha1FromShortUrlToken(token: string): string | null {
  const body = token.split(".")[0] ?? "";
  if (body.length === 0) return null;

  let value = 0n;
  for (const char of body) {
    const index = BASE62.indexOf(char);
    if (index < 0) return null;
    value = value * 62n + BigInt(index);
  }

  const hex = value.toString(16);
  if (hex.length > SHA1_HEX_LENGTH) return null;
  return hex.padStart(SHA1_HEX_LENGTH, "0");
}

/** `upload://<base62>.<ext>` -> the upload's sha1 hex, or null. */
export function shortUrlToSha1(url: string): string | null {
  if (!url.startsWith("upload://")) return null;
  return sha1FromShortUrlToken(url.slice("upload://".length));
}

/** A sha1 hex -> its base62 encoding. The inverse of the two above. */
export function base62FromSha1(sha1: string): string {
  let value = BigInt(`0x${sha1}`);
  if (value === 0n) return "0";
  let encoded = "";
  while (value > 0n) {
    encoded = BASE62[Number(value % 62n)] + encoded;
    value /= 62n;
  }
  return encoded;
}

/** `<base62>.<ext>` — the token, without the scheme. */
export function shortUrlToken(sha1: string, extension: string | null): string {
  const base62 = base62FromSha1(sha1);
  return extension ? `${base62}.${extension}` : base62;
}

/**
 * `upload://<base62>.<ext>` — what `POST /uploads.json` answers with and what
 * the composer writes into the markdown.
 */
export function shortUrlFor(sha1: string, extension: string | null): string {
  return `upload://${shortUrlToken(sha1, extension)}`;
}

/** `/uploads/short-url/<base62>.<ext>` — where those bytes are served. */
export function shortUrlPath(sha1: string, extension: string | null): string {
  return `/uploads/short-url/${shortUrlToken(sha1, extension)}`;
}
