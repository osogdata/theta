import { and, eq, inArray } from "drizzle-orm";
import { legacyIds } from "../db/schema/index.ts";
import { isLegacyId } from "../lib/legacy-id.ts";
import type { DataContext } from "./context.ts";

/**
 * OLD ID -> NEW ID (OSO-883). drizzle/0076 rewrote every wire-visible key to a
 * random fifteen-digit number and recorded the old one here; this is how an
 * address made before that — a link in sent mail, a push already on a phone,
 * a post shared on social media — still finds its row.
 *
 * NO VIEWER FILTER, on purpose: this answers "which new number is old 187",
 * not "may you see it". The row's own read decides that, exactly as it would
 * for the new number. An old number was public already, and the table holds
 * nothing created since, so it re-opens no enumeration.
 */

/** The tables that were remapped — `legacy_ids.entity`. */
export type LegacyEntity =
  | "users"
  | "groups"
  | "posts"
  | "uploads"
  | "events"
  | "conversations"
  | "messages"
  | "post_attachments"
  | "message_attachments"
  | "notifications"
  | "sessions"
  | "memberships"
  | "group_rules"
  | "documents"
  | "document_folders"
  | "custom_emojis"
  | "polls"
  | "moderation_flags"
  | "moderation_words"
  | "dm_reports"
  | "broadcasts"
  | "feedbacks"
  | "data_exports"
  | "group_bot_traces"
  | "news_items";

export async function resolveLegacyId(
  ctx: DataContext,
  entity: LegacyEntity,
  oldId: number,
): Promise<number | null> {
  if (!isLegacyId(oldId)) return null;
  const rows = await ctx.tx
    .select({ newId: legacyIds.newId })
    .from(legacyIds)
    .where(and(eq(legacyIds.entity, entity), eq(legacyIds.oldId, oldId)))
    .limit(1);
  return rows[0]?.newId ?? null;
}

/** `resolveLegacyId` for several at once: old -> new, for the ones that exist. */
export async function resolveLegacyIds(
  ctx: DataContext,
  entity: LegacyEntity,
  oldIds: readonly number[],
): Promise<Map<number, number>> {
  const wanted = [...new Set(oldIds.filter(isLegacyId))];
  if (wanted.length === 0) return new Map();
  const rows = await ctx.tx
    .select({ oldId: legacyIds.oldId, newId: legacyIds.newId })
    .from(legacyIds)
    .where(and(eq(legacyIds.entity, entity), inArray(legacyIds.oldId, wanted)));
  return new Map(rows.map((r) => [r.oldId, r.newId]));
}
