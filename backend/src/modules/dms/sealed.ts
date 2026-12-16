import { isSealed, openField, sealField } from "../../crypto/dm/cipher.ts";
import { DmKeysUnavailableError, DmOpenError } from "../../crypto/dm/errors.ts";
import { conversationKeys, ensureConversationKey, unwrapKeys } from "../../crypto/dm/keys.ts";
import { dmMetrics } from "../../crypto/dm/metrics.ts";
import type { DataContext } from "../../data/context.ts";
import type { Block } from "../../lib/body-blocks.ts";

/**
 * DM TEXT, SEALED AND OPENED — one place for every AAD and placeholder
 * (theta-internal/plans/superpowers/specs/2026-09-25-dm-encryption-design.md §2, §5).
 *
 * The data layer (src/data/dms.ts, notifications.ts, bot-traces.ts,
 * data-exports.ts) calls these with the keys it fetched for its page;
 * nothing above the data layer ever sees ciphertext.
 *
 * AAD = `<table>:<row id>:<field>:c=<conversation id>`. A value copied to
 * another row, field or conversation fails to open.
 *
 * RELEASE B: every stored value is sealed (drizzle/0096's CHECKs); one that
 * is not is an open failure, never passed through. `''` (and `[]` for blocks)
 * is what delete and scrub write, and stays as it is.
 *
 * A VALUE THAT WILL NOT OPEN is a placeholder, never an exception: the
 * thread still loads. It is logged with ids — never content, never a key —
 * and counted in `theta_dm_open_failures_total`, which pages somebody.
 *
 * WHAT A BROKEN FIELD OPENS TO depends on where it is shown: a message field
 * gets the spec's placeholder; a conversation NAME opens to NULL, so the
 * client falls back to the participant names (a thread titled "[Beskeden
 * kunne ikke vises]" would read as a broken message); a notification excerpt
 * opens to "" (no preview), and a bot transcript to [] — each caller passes
 * its own `unreadable`.
 */
export const UNREADABLE_TEXT = "[Beskeden kunne ikke vises]";
export const UNREADABLE_HTML = `<p>${UNREADABLE_TEXT}</p>`;
export const UNREADABLE_BLOCKS: Block[] = [
  { type: "paragraph", content: [{ type: "text", text: UNREADABLE_TEXT }] },
];

export interface FieldRef {
  table: string;
  id: number | string;
  field: string;
  conversationId: number;
}

export type MessageField = "body_raw" | "body_html" | "body_blocks" | "action_text";

export const aadOf = (ref: FieldRef): string =>
  `${ref.table}:${ref.id}:${ref.field}:c=${ref.conversationId}`;
export const messageRef = (id: number, conversationId: number, field: MessageField): FieldRef => ({
  table: "messages", id, field, conversationId,
});
export const nameRef = (conversationId: number): FieldRef => ({
  table: "conversations", id: conversationId, field: "name", conversationId,
});
export const excerptRef = (notificationId: number, conversationId: number): FieldRef => ({
  table: "notifications", id: notificationId, field: "excerpt", conversationId,
});
export const snapshotRef = (reportId: number, n: number, conversationId: number): FieldRef => ({
  table: "dm_reports", id: reportId, field: `snapshot:${n}`, conversationId,
});
export const transcriptRef = (traceId: number, conversationId: number): FieldRef => ({
  table: "group_bot_traces", id: traceId, field: "transcript", conversationId,
});
/**
 * One picture's description on a report snapshot line (OSO-1339): DM text,
 * frozen with the line's own text and sealed like it, `k` its place among
 * the line's pictures.
 */
export const snapshotPictureRef = (reportId: number, n: number, k: number, conversationId: number): FieldRef => ({
  table: "dm_reports", id: reportId, field: `snapshot:${n}:picture:${k}`, conversationId,
});
/**
 * A DM picture's description (OSO-1339): the sender's words about what it
 * shows, sealed like the message's own text. Keyed by (message, upload), the
 * pair `message_attachments` holds once, so the value opens only on its own
 * row; its own `id` is not known before the insert.
 */
export const attachmentAltRef = (messageId: number, uploadId: number, conversationId: number): FieldRef => ({
  table: "message_attachments", id: `${messageId}:${uploadId}`, field: "alt_text", conversationId,
});
/**
 * A Messenger import's STAGED message text (OSO-1016): DM text before it is a
 * message, held in `messenger_import_items` until the commit job seals it
 * again as the message's own fields. The row's key is (import, idx).
 */
export const importItemRef = (importId: number, idx: number, conversationId: number): FieldRef => ({
  table: "messenger_import_items", id: `${importId}:${idx}`, field: "body", conversationId,
});
const storedResponseRef = (where: { userId: number; key: string; conversationId: number }): FieldRef => ({
  table: "idempotency_keys",
  id: `${where.userId}:${encodeURIComponent(where.key)}`,
  field: "body",
  conversationId: where.conversationId,
});

function openFailed(ref: FieldRef, reason: string): void {
  dmMetrics.openFailures += 1;
  // eslint-disable-next-line no-console
  console.warn(
    `[theta-dm] could not open ${ref.table}.${ref.field} id=${ref.id} conversation=${ref.conversationId}: ${reason}`,
  );
}

/* ---------------------------------------------------------------- text */

/** `''` stays `''` — what delete and scrub write, and the gated excerpt. */
export function sealText(key: Buffer, ref: FieldRef, text: string): string {
  if (text === "") return text;
  return sealField(key, aadOf(ref), text);
}

export function sealNullable(key: Buffer, ref: FieldRef, text: string | null): string | null {
  return text === null ? null : sealText(key, ref, text);
}

export function openText(
  key: Buffer | undefined,
  ref: FieldRef,
  stored: string,
  unreadable: string = UNREADABLE_TEXT,
): string {
  if (stored === "") return stored;
  if (!isSealed(stored)) {
    openFailed(ref, "not sealed"); // Release B: nothing may be plaintext any more
    return unreadable;
  }
  if (!key) {
    openFailed(ref, "no key");
    return unreadable;
  }
  try {
    return openField(key, aadOf(ref), stored);
  } catch (err) {
    openFailed(ref, err instanceof DmOpenError ? err.reason : "error");
    return unreadable;
  }
}

export function openNullable(
  key: Buffer | undefined,
  ref: FieldRef,
  stored: string | null,
  unreadable?: string,
): string | null {
  return stored === null ? null : openText(key, ref, stored, unreadable);
}

/* ---------------------------------------------------------------- jsonb */

export interface SealedJson {
  enc: string;
}

export function isSealedJson(value: unknown): value is SealedJson {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as { enc?: unknown }).enc === "string"
  );
}

export function sealJson(key: Buffer, ref: FieldRef, value: unknown): unknown {
  return { enc: sealField(key, aadOf(ref), JSON.stringify(value)) } satisfies SealedJson;
}

export function openJson<T>(key: Buffer | undefined, ref: FieldRef, stored: unknown, unreadable: T): T {
  if (Array.isArray(stored) && stored.length === 0) return stored as T; // the scrub's []
  if (!isSealedJson(stored)) {
    openFailed(ref, "not sealed");
    return unreadable;
  }
  if (!key) {
    openFailed(ref, "no key");
    return unreadable;
  }
  try {
    return JSON.parse(openField(key, aadOf(ref), stored.enc)) as T;
  } catch (err) {
    openFailed(ref, err instanceof DmOpenError ? err.reason : "error");
    return unreadable;
  }
}

/* ---------------------------------------------------------------- messages */

export type StoredBlocks = Block[] | SealedJson;

export function sealMessageBody(
  key: Buffer,
  id: number,
  conversationId: number,
  body: { bodyRaw: string; bodyHtml: string; bodyBlocks: Block[] },
): { bodyRaw: string; bodyHtml: string; bodyBlocks: StoredBlocks } {
  return {
    bodyRaw: sealText(key, messageRef(id, conversationId, "body_raw"), body.bodyRaw),
    bodyHtml: sealText(key, messageRef(id, conversationId, "body_html"), body.bodyHtml),
    bodyBlocks: sealJson(key, messageRef(id, conversationId, "body_blocks"), body.bodyBlocks) as StoredBlocks,
  };
}

export function openMessageText(
  key: Buffer | undefined,
  id: number,
  conversationId: number,
  row: {
    bodyRaw?: string | null;
    bodyHtml?: string | null;
    bodyBlocks?: StoredBlocks | null;
    actionText?: string | null;
  },
): { bodyRaw: string | null; bodyHtml: string | null; bodyBlocks: Block[] | null; actionText: string | null } {
  return {
    bodyRaw: openNullable(key, messageRef(id, conversationId, "body_raw"), row.bodyRaw ?? null),
    bodyHtml: openNullable(key, messageRef(id, conversationId, "body_html"), row.bodyHtml ?? null, UNREADABLE_HTML),
    bodyBlocks:
      row.bodyBlocks == null
        ? null
        : openJson<Block[]>(key, messageRef(id, conversationId, "body_blocks"), row.bodyBlocks, UNREADABLE_BLOCKS),
    actionText: openNullable(key, messageRef(id, conversationId, "action_text"), row.actionText ?? null),
  };
}

/* ---------------------------------------------------------------- names */

export function sealName(key: Buffer, conversationId: number, name: string | null): string | null {
  return sealNullable(key, nameRef(conversationId), name);
}

/** A broken name opens to NULL: the client falls back to participant names. */
export function openName(key: Buffer | undefined, conversationId: number, stored: string | null): string | null {
  if (stored === null) return null;
  const opened = openText(key, nameRef(conversationId), stored, "");
  return opened === "" ? null : opened;
}

/* ---------------------------------------------------------------- idempotent replays */

/**
 * `idempotency_keys.body` holds the created resource for 24 hours so a retry
 * can be answered — for POST /conversations and POST …/messages that is DM
 * text. Stored as `{enc, c}` under the conversation's key: `c` names the
 * conversation so the replay knows which key to fetch, and is bound into the
 * AAD, so pointing it at another conversation makes the value fail to open.
 *
 * A REPLAY THAT WILL NOT OPEN IS 503, not a placeholder: the client is asking
 * for the exact response it missed, and a body with a placeholder in it would
 * be a different response under the same key.
 */
export async function sealStoredResponse(
  ctx: DataContext,
  where: { userId: number; key: string; conversationId: number },
  body: unknown,
): Promise<unknown> {
  return sealStoredResponseWith(await ensureConversationKey(ctx, where.conversationId), where, body);
}

/** The same, with the key in hand — the DM backfill's (src/db/dm-jobs.ts). */
export function sealStoredResponseWith(
  key: Buffer,
  where: { userId: number; key: string; conversationId: number },
  body: unknown,
): SealedJson & { c: number } {
  return { enc: sealField(key, aadOf(storedResponseRef(where)), JSON.stringify(body)), c: where.conversationId };
}

export async function openStoredResponse(
  ctx: DataContext,
  stored: unknown,
  where: { userId: number; key: string },
): Promise<unknown> {
  if (!isSealedJson(stored)) return stored;
  const conversationId = Number((stored as { c?: unknown }).c);
  if (!Number.isSafeInteger(conversationId) || conversationId <= 0) {
    throw new DmKeysUnavailableError("idempotent replay: the stored body names no conversation");
  }
  const key = (await conversationKeys(ctx, [conversationId])).get(conversationId);
  if (!key) throw new DmKeysUnavailableError(`idempotent replay: no key for conversation ${conversationId}`);
  try {
    return JSON.parse(openField(key, aadOf(storedResponseRef({ ...where, conversationId })), stored.enc));
  } catch {
    throw new DmKeysUnavailableError(`idempotent replay for conversation ${conversationId} does not open`);
  }
}

/**
 * A sealed name handed over WITH its wrapped key (OSO-1713): what a definer
 * function answers to somebody who holds no seat and so cannot read the key
 * row themselves. A name that will not open is no name.
 */
export async function openSealedName(
  conversationId: number,
  sealed: string | null,
  wrapped: string | null,
): Promise<string | null> {
  if (sealed == null || wrapped == null) return null;
  return openName((await unwrapKeys([wrapped])).get(wrapped), conversationId, sealed);
}
