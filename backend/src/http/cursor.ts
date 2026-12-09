import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { activeKeyId, purposeKey } from "../crypto/keys.ts";
import { Problem } from "./problems.ts";

/**
 * Cursors — one scheme, on every collection, no exceptions (spec §1.3 / D4).
 *
 * `?cursor=<opaque>&limit=<1..100>`. The cursor is base64url of a signed blob
 * holding THREE things and nothing else:
 *
 *   f  a FINGERPRINT of the sort and the filter set this page was produced by
 *   k  the SORT KEY of the last row of that page, as text
 *   i  that row's id, the tiebreak
 *   u  the leading "pinned first" flag, when the sort has one
 *
 * Signed, because the cursor is a WHERE clause the client hands back. Unsigned
 * it is a parameter a caller can edit, and `k`/`i` go straight into a keyset
 * predicate — so an edited cursor is a caller choosing which rows a query
 * starts from. Not a leak on its own (the visibility predicate is still in the
 * same WHERE clause), but an input we would be trusting for no reason. One HMAC
 * removes the question.
 *
 * Fingerprinted, because §1.3 says "a cursor presented against a different sort
 * or filter set is `400 cursorMismatch` — not a subtly wrong page". A cursor
 * from `sort=newest` fed into `sort=popular` names a `created_at` where the
 * query expects an engagement score; without the fingerprint that is a page of
 * silently wrong rows, the failure nobody reports because it looks like data.
 *
 * The key is TEXT because it is carried back into the query as an explicitly
 * cast parameter (`::timestamptz`, `::numeric`), so the blob does not have to
 * encode a Postgres type and JSON does not have to round-trip a timestamp or a
 * numeric without losing precision. The CALLER of `decodeCursor` owns the cast
 * and therefore owns the type — see `groupFeedPage` in src/data/content.ts.
 *
 * Not here: `prevCursor` (§1.3 gives it to the domains that page backwards — DM
 * history — and this file returns `null` for everyone else) and any notion of
 * an offset. There is no `total`; a count that is product-visible is a domain
 * field.
 */

export const DEFAULT_LIMIT = 20;
export const MAX_LIMIT = 100;

/**
 * The two parameters every collection accepts. Merge into a route's
 * `z.strictObject({...})`, never spread as a separate object — the strictness
 * is what makes `?limitt=50` a 400 instead of a silent default (§1.4).
 */
export const paginationFields = {
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).optional(),
};

/** The position of one row in a sorted stream. */
export interface CursorPosition {
  /**
   * The leading sort flag, `pinned_at IS NULL`. Pinned rows sort FIRST, so
   * this ascends while everything after it descends — which is why the keyset
   * predicate cannot be one row-value comparison.
   */
  unpinned: boolean;
  /**
   * A leading sort RANK, ascending, for a sort with more than two leading
   * groups: the member list's admins, then moderators, then members. Absent
   * where a sort has none.
   */
  rank?: number;
  /** The sort column's value on that row, rendered as text. */
  key: string;
  id: number;
}

const BlobSchema = z.object({
  f: z.string(),
  u: z.boolean(),
  r: z.number().int().optional(),
  k: z.string(),
  i: z.number().int().positive(),
});

/**
 * A stable fingerprint of everything that decides which rows a collection
 * returns and in what order.
 *
 * Pass the sort AND every active filter. Leaving a filter out is how a cursor
 * from one filtered list silently pages another.
 */
export function cursorFingerprint(
  ...parts: (string | number | boolean | null | undefined)[]
): string {
  const joined = parts.map((p) => (p == null ? "" : String(p))).join("\u0000");
  return createHmac("sha256", secret()).update(joined).digest("base64url").slice(0, 12);
}

export function encodeCursor(fingerprint: string, position: CursorPosition): string {
  const blob = JSON.stringify({
    f: fingerprint,
    u: position.unpinned,
    ...(position.rank !== undefined ? { r: position.rank } : {}),
    k: position.key,
    i: position.id,
  });
  const body = Buffer.from(blob, "utf8").toString("base64url");
  return `${body}.${sign(body)}`;
}

/**
 * `?cursor=` -> a position, or a `400 cursorMismatch`.
 *
 * Every failure mode answers the SAME code: a tampered signature, a truncated
 * blob and a cursor from another sort are all "this cursor cannot be used
 * here, reload". Distinguishing them would tell a caller which half of the
 * check they failed and buys a client nothing — `cursorMismatch`'s Danish
 * message already says what to do.
 */
export function decodeCursor(raw: string, fingerprint: string): CursorPosition {
  const dot = raw.indexOf(".");
  if (dot <= 0) throw new Problem("cursorMismatch");

  const body = raw.slice(0, dot);
  const mac = raw.slice(dot + 1);
  if (!verify(body, mac)) throw new Problem("cursorMismatch");

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    throw new Problem("cursorMismatch");
  }

  const blob = BlobSchema.safeParse(parsed);
  if (!blob.success) throw new Problem("cursorMismatch");
  if (blob.data.f !== fingerprint) throw new Problem("cursorMismatch");

  return {
    unpinned: blob.data.u,
    ...(blob.data.r !== undefined ? { rank: blob.data.r } : {}),
    key: blob.data.k,
    id: blob.data.i,
  };
}

/** `?limit=`, clamped by the schema and defaulted here so one number exists. */
export function limitOf(query: { limit?: number | undefined }): number {
  return query.limit ?? DEFAULT_LIMIT;
}

/**
 * The `page` object, built from the one honest source: a query that asked for
 * `limit + 1` rows and a caller that kept `limit` of them (§1.3).
 */
export function pageInfo(input: {
  limit: number;
  hasMore: boolean;
  fingerprint: string;
  last: CursorPosition | null;
  /**
   * The FIRST row of this page, for the domains that page backwards — DM
   * history is read newest-first and scrolled upwards, so "the page before
   * this one" is a real request there and nowhere else yet.
   *
   * Omit both `first` and `hasPrev` and `prevCursor` stays `null`, which is
   * what every forward-only collection wants.
   */
  first?: CursorPosition | null;
  hasPrev?: boolean;
}): { nextCursor: string | null; prevCursor: string | null; hasMore: boolean; limit: number } {
  return {
    nextCursor:
      input.hasMore && input.last
        ? encodeCursor(input.fingerprint, input.last)
        : null,
    // Explicitly null rather than absent for the forward-only majority:
    // D14, an absent optional is `null`.
    prevCursor:
      input.hasPrev && input.first
        ? encodeCursor(input.fingerprint, input.first)
        : null,
    hasMore: input.hasMore,
    limit: input.limit,
  };
}

// Internals

/**
 * The `cursor` purpose key under the ACTIVE key id. A cursor is not a
 * credential — the worst a forged one does is start a page the caller could
 * have scrolled to anyway — so it carries no key id: a rotation simply makes
 * open cursors answer `cursorMismatch`, and the client reloads page one.
 */
function secret(): Buffer {
  return purposeKey("cursor", activeKeyId());
}

function sign(body: string): string {
  return createHmac("sha256", secret()).update(body).digest("base64url").slice(0, 22);
}

function verify(body: string, mac: string): boolean {
  const expected = Buffer.from(sign(body), "utf8");
  const given = Buffer.from(mac, "utf8");
  if (expected.length !== given.length) return false;
  return timingSafeEqual(expected, given);
}

/**
 * Composite sort keys — one packing convention, not five.
 *
 * `CursorPosition` carries ONE text key and one id tiebreak, and five domains
 * need more than one column in it:
 *
 *   ranked user search   (rank, lower(name))
 *   the search union     (rank, resultType) — a group with id 5 and a post
 *                        with id 5 are both "id 5", so the id alone cannot
 *                        break a tie ACROSS result kinds
 *   the notification feed (createdAt, kind) — the same union problem, one
 *                        stream drawn from several source tables
 *   the reaction summary (count, lastUsedAt)
 *   DM history           paged backwards as well as forwards
 *
 * Left alone, each domain invents its own separator and its own escaping,
 * three of them get it subtly wrong for a value that contains the separator,
 * and the bug surfaces as a page that silently repeats or drops one row.
 *
 * So: ONE packing, here, with the separator escaped rather than assumed
 * absent. The key stays TEXT — the caller still owns the cast on the way into
 * the query, exactly as `decodeCursor`'s contract says.
 *
 * The separator is US (U+001F) and the escape is RS (U+001E): both are control
 * characters, so neither can occur in a display name, a slug, a timestamp or a
 * numeric rank — and the escaping below means "cannot occur" is not load
 * bearing anyway.
 */

const KEY_SEPARATOR = "\u001f";
const KEY_ESCAPE = "\u001e";

/**
 * Pack several sort-key components into the cursor's one `key` slot.
 *
 * Order matters and must match the query's ORDER BY exactly. A `null`
 * component packs as an empty string, so the query must sort NULLs explicitly
 * (`NULLS LAST`) rather than relying on Postgres' default for the direction.
 */
export function packKey(parts: (string | number | null)[]): string {
  return parts
    .map((part) => (part == null ? "" : String(part)))
    .map((s) =>
      s
        .split(KEY_ESCAPE)
        .join(KEY_ESCAPE + KEY_ESCAPE)
        .split(KEY_SEPARATOR)
        .join(KEY_ESCAPE + "s"),
    )
    .join(KEY_SEPARATOR);
}

/**
 * Unpack what `packKey` produced, into exactly `count` components.
 *
 * Missing components pad with `""` rather than throwing: a cursor minted by an
 * older deploy with fewer components should degrade to a usable page, and the
 * fingerprint has already refused the cursors that genuinely cannot be
 * honoured here.
 */
export function unpackKey(key: string, count: number): string[] {
  const parts = key
    .split(KEY_SEPARATOR)
    .map((s) =>
      s
        .split(KEY_ESCAPE + "s")
        .join(KEY_SEPARATOR)
        .split(KEY_ESCAPE + KEY_ESCAPE)
        .join(KEY_ESCAPE),
    );
  while (parts.length < count) parts.push("");
  return parts.slice(0, count);
}

/**
 * A KEY PART THE CALLER MAY NOT READ (OSO-1430).
 *
 * The cursor is signed, not secret: its blob is base64 JSON anybody can
 * decode. Anbefalet's score is the one sort key that must not be readable —
 * a private group's exact score is solvable for its activity — so it travels
 * AES-256-GCM-sealed under its own derived key (`cursor-enc`), with a random
 * IV, and only this process can turn it back into the keyset bound. Like the
 * MAC, it carries no key id: a rotation makes open cursors `cursorMismatch`.
 */
const SEAL_IV_BYTES = 12;
const SEAL_TAG_BYTES = 16;

export function sealKeyPart(plain: string): string {
  const iv = randomBytes(SEAL_IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", purposeKey("cursor-enc", activeKeyId()), iv);
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
}

/** What `sealKeyPart` sealed, or a `400 cursorMismatch` for anything else. */
export function openKeyPart(sealed: string): string {
  const bytes = Buffer.from(sealed, "base64url");
  if (bytes.length < SEAL_IV_BYTES + SEAL_TAG_BYTES) throw new Problem("cursorMismatch");
  try {
    const decipher = createDecipheriv(
      "aes-256-gcm",
      purposeKey("cursor-enc", activeKeyId()),
      bytes.subarray(0, SEAL_IV_BYTES),
    );
    decipher.setAuthTag(bytes.subarray(SEAL_IV_BYTES, SEAL_IV_BYTES + SEAL_TAG_BYTES));
    return Buffer.concat([decipher.update(bytes.subarray(SEAL_IV_BYTES + SEAL_TAG_BYTES)), decipher.final()]).toString(
      "utf8",
    );
  } catch {
    throw new Problem("cursorMismatch");
  }
}

/**
 * Timestamp sort keys — render at the COLUMN's precision, not JavaScript's.
 *
 * THE BUG THIS EXISTS TO PREVENT, found by the Step 3 batch-1 review and
 * present in three independently-written pagers before it was:
 *
 *   `timestamptz` has no precision modifier in this schema, so Postgres stores
 *   MICROSECONDS. A JavaScript `Date` holds MILLISECONDS. Rendering a keyset
 *   bound with `date.toISOString()` therefore TRUNCATES the last three digits,
 *   and the next page's predicate is `column < '…123Z'` — which is false for a
 *   row at `…123400`. That row is never returned by ANY page.
 *
 *   It is invisible in a test suite that inserts rows one statement at a time,
 *   and it fires the moment two rows share a millisecond: a bulk publish, a
 *   broadcast fan-out, an ETL import, or any transaction writing two rows with
 *   one `now()`.
 *
 * THE RULE, and it is not optional: a query whose sort key is a timestamp must
 * select that key AS TEXT (`${column}::text`), and pass the string through
 * unchanged. Postgres renders full precision; the string survives the cursor
 * blob; and the bound goes back in as `${key}::timestamptz`, which parses it
 * exactly. Never let a timestamp sort key become a `Date` on the way out.
 *
 * `timestampKey` is the chokepoint that makes a violation loud instead of
 * silent — a `Date` reaching it is a query that forgot the `::text`.
 */
export function timestampKey(value: string | Date | number): string {
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  throw new Error(
    "cursor: a timestamp sort key arrived as a Date, which is millisecond " +
      "precision and silently drops rows sharing a millisecond with the page " +
      "boundary. Select the sort key as `${column}::text` so Postgres renders " +
      "microseconds, and pass that string through unchanged.",
  );
}
