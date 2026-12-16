import { and, inArray, isNotNull, sql } from "drizzle-orm";
import { conversations } from "../db/schema/index.ts";
import type { DataContext } from "./context.ts";

/**
 * THE WRAPPED CONVERSATION KEYS — the only reads and writes of
 * `conversations.dek_wrapped` (DM encryption spec §1).
 *
 * src/crypto/dm/keys.ts imports THIS FILE directly rather than the barrel:
 * the barrel re-exports dms.ts, and dms.ts imports keys.ts, so going through
 * it would make a cycle. It is still exported from the barrel, as every
 * repository is.
 *
 * Under a request's viewer these reads are filtered by RLS like any other:
 * a non-participant gets no key. Moderators reach report keys through
 * `app_dm_report_keys` (drizzle/0092), not through this table.
 */
export async function wrappedConversationKeys(
  ctx: DataContext,
  ids: readonly number[],
): Promise<Map<number, string>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const rows = await ctx.tx
    .select({ id: conversations.id, dekWrapped: conversations.dekWrapped })
    .from(conversations)
    .where(and(inArray(conversations.id, unique), isNotNull(conversations.dekWrapped)));
  return new Map(rows.map((r) => [r.id, r.dekWrapped as string]));
}

/**
 * Of these conversations, the ones whose row no longer exists — so their
 * sealed fields elsewhere can never open again, by design (OSO-1983).
 * `app_conversations_gone` (drizzle/0188) looks past RLS: under a viewer, a
 * conversation they are not in reads like a missing one, and is not gone.
 */
export async function goneConversations(
  ctx: DataContext,
  ids: readonly number[],
): Promise<Set<number>> {
  const unique = [...new Set(ids)].filter((id) => Number.isSafeInteger(id) && id > 0);
  if (unique.length === 0) return new Set();
  const rows = await ctx.tx.execute<{ id: string | number }>(sql`
    SELECT g AS id FROM app_conversations_gone(${`{${unique.join(",")}}`}::bigint[]) AS g`);
  return new Set([...rows].map((r) => Number(r.id)));
}

/**
 * Store a first key — only if there is none. Raw SQL, so `updated_at` does
 * not move (that column is the inbox fingerprint, and a key is not news).
 *
 * `false` means somebody else's key won. Two first writers block on the row
 * lock; the loser's UPDATE re-checks `dek_wrapped IS NULL` after the winner
 * commits and matches nothing. The caller must re-read in a NEW statement —
 * this statement's snapshot predates the winner.
 */
export async function setConversationKeyIfMissing(
  ctx: DataContext,
  id: number,
  wrapped: string,
): Promise<boolean> {
  const rows = await ctx.tx.execute<{ id: string }>(sql`
    UPDATE conversations SET dek_wrapped = ${wrapped}
     WHERE id = ${id} AND dek_wrapped IS NULL
    RETURNING id`);
  return [...rows].length > 0;
}

/** The wrapped key behind each report the viewer may moderate (drizzle/0092). */
export async function wrappedReportKeys(
  ctx: DataContext,
  reportIds: readonly number[],
): Promise<Map<number, { conversationId: number; wrapped: string }>> {
  const unique = [...new Set(reportIds)].filter((id) => Number.isSafeInteger(id) && id > 0);
  if (unique.length === 0) return new Map();
  const rows = await ctx.tx.execute<{
    report_id: string | number;
    conversation_id: string | number;
    dek_wrapped: string;
  }>(sql`
    SELECT report_id, conversation_id, dek_wrapped
      FROM app_dm_report_keys(${`{${unique.join(",")}}`}::bigint[])`);
  return new Map(
    [...rows].map((r) => [
      Number(r.report_id),
      { conversationId: Number(r.conversation_id), wrapped: r.dek_wrapped },
    ]),
  );
}
