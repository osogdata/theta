import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { eventEditors, eventMutes, groups, memberships } from "../db/schema/index.ts";
import { groupExists } from "../db/visibility.ts";
import type { DataContext } from "./context.ts";

/**
 * WHO ORGANIZES AN EVENT, AND WHO SWITCHED IT OFF — OSO-1228
 *
 * Co-editors, the organizing group and the per-person mute, read and written.
 * What the viewer may DO with them is `eventViewerFactsFor` in `./events.ts`;
 * this file only reads and writes rows.
 */

export interface EventEditorRow {
  eventId: number;
  userId: number;
  name: string | null;
  avatarUploadId: number | null;
  nameVerified: boolean;
}

/**
 * The co-editors in force of every event on a page, oldest grant first —
 * `app_event_editor_ids` (drizzle/0121), the one spelling of "an editor row
 * whose person is still an active member of one of the event's groups".
 */
export async function activeEditorsFor(
  ctx: DataContext,
  eventIds: number[],
): Promise<EventEditorRow[]> {
  if (eventIds.length === 0) return [];
  const rows = await ctx.tx.execute<{
    event_id: string | number;
    user_id: string | number;
    name: string | null;
    avatar_upload_id: string | number | null;
    name_verified: boolean;
  }>(sql`
    SELECT aee.id AS event_id, aeu.id AS user_id, aeu.name, aeu.avatar_upload_id, aeu.name_verified
      FROM events aee
      CROSS JOIN LATERAL app_event_editor_ids(aee.id) WITH ORDINALITY AS ael(user_id, ord)
      JOIN users aeu ON aeu.id = ael.user_id
     WHERE aee.id IN ${eventIds}
     ORDER BY aee.id, ael.ord`);
  return [...rows].map((r) => ({
    eventId: Number(r.event_id),
    userId: Number(r.user_id),
    name: r.name,
    avatarUploadId: r.avatar_upload_id == null ? null : Number(r.avatar_upload_id),
    nameVerified: Boolean(r.name_verified),
  }));
}

/**
 * Idempotent: adding somebody twice is one row. True when the row is new.
 * An id that is nobody's writes nothing, rather than failing the foreign key:
 * the route then answers it as it answers a non-member.
 */
export async function addEditor(ctx: DataContext, eventId: number, userId: number): Promise<boolean> {
  const rows = await ctx.tx.execute<{ user_id: string | number }>(sql`
    INSERT INTO event_editors (event_id, user_id)
    SELECT ${eventId}, aeu.id FROM users aeu WHERE aeu.id = ${userId}
    ON CONFLICT DO NOTHING
    RETURNING user_id`);
  return [...rows].length > 0;
}

export async function removeEditor(ctx: DataContext, eventId: number, userId: number): Promise<void> {
  await ctx.tx
    .delete(eventEditors)
    .where(and(eq(eventEditors.eventId, eventId), eq(eventEditors.userId, userId)));
}

/**
 * The organizing group as its page names it: under `groupExists`, the shell
 * rule that names every host chip (a Skjult host included, OSO-932).
 */
export interface HostGroupRow {
  id: number;
  name: string;
  coverImageId: number | null;
}

export async function hostGroupsFor(ctx: DataContext, groupIds: number[]): Promise<HostGroupRow[]> {
  const ids = [...new Set(groupIds)];
  if (ids.length === 0) return [];
  const rows = await ctx.tx
    .select({ id: groups.id, name: groups.name, coverImageId: groups.coverImageId })
    .from(groups)
    .where(and(inArray(groups.id, ids), isNull(groups.deletedAt), groupExists(groups.id, ctx.viewer.id)));
  return rows.map((r) => ({ id: Number(r.id), name: r.name, coverImageId: r.coverImageId }));
}

/**
 * Which of `groupIds` the viewer is an ACTIVE ADMIN of — the rule `canEdit`
 * reads for a group admin, asked of the groups an organizer change names.
 */
export async function adminGroupIds(ctx: DataContext, groupIds: number[]): Promise<number[]> {
  const viewer = ctx.viewer.id;
  if (viewer == null || groupIds.length === 0) return [];
  const rows = await ctx.tx
    .select({ id: memberships.groupId })
    .from(memberships)
    .where(
      and(
        inArray(memberships.groupId, groupIds),
        eq(memberships.userId, viewer),
        eq(memberships.status, "active"),
        eq(memberships.role, "admin"),
      ),
    );
  return rows.map((r) => Number(r.id));
}

/** The viewer's own mute on an event, switched on or off. Idempotent. */
export async function setEventMuted(ctx: DataContext, eventId: number, muted: boolean): Promise<void> {
  const viewer = ctx.viewer.id;
  if (viewer == null) return;
  if (muted) {
    await ctx.tx.insert(eventMutes).values({ eventId, userId: viewer }).onConflictDoNothing();
  } else {
    await ctx.tx
      .delete(eventMutes)
      .where(and(eq(eventMutes.eventId, eventId), eq(eventMutes.userId, viewer)));
  }
}

/**
 * Everybody who muted any of `eventIds`, as `"event:user"` keys — the
 * notification chokepoint's one read for a whole audience. Keyed on the
 * events alone: an event's mutes are a handful, its audience can be a group of
 * thousands. Not the viewer's own rows: `event_mutes` is readable for exactly
 * this (drizzle/0121).
 */
export async function eventMuteKeys(ctx: DataContext, eventIds: number[]): Promise<Set<string>> {
  if (eventIds.length === 0) return new Set();
  const rows = await ctx.tx
    .select({ eventId: eventMutes.eventId, userId: eventMutes.userId })
    .from(eventMutes)
    .where(inArray(eventMutes.eventId, [...new Set(eventIds)]));
  return new Set(rows.map((r) => `${r.eventId}:${r.userId}`));
}
