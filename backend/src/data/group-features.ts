import { and, eq } from "drizzle-orm";
import { groupFeatures } from "../db/schema/index.ts";
import type { DataContext } from "./context.ts";

/**
 * Every experiment this platform can switch on for a single group.
 *
 * A CLOSED UNION, even though the column is free text: the database stores
 * what it is told, and this is what stops a typo becoming a flag that is
 * permanently off with nothing to say why. Adding an experiment is a line
 * here; retiring one is deleting the line and the rows
 * (`DELETE FROM group_features WHERE feature = '…'`), never a migration.
 */
export const GROUP_FEATURES = ["group_bots", "messenger_import", "bob"] as const;
export type GroupFeature = (typeof GROUP_FEATURES)[number];

/**
 * Is this experiment on for this group?
 *
 * ABSENT MEANS OFF, so this is the safe direction by construction: a group
 * nobody has considered, a feature nobody has enabled, and a row explicitly
 * set to `false` all answer the same. Every caller may treat `false` as "this
 * does not exist here" without asking which of the three it was.
 *
 * Reads run under the caller's own RLS (`group_features_read`), so a viewer
 * who cannot see the group's content cannot learn what is enabled for it.
 */
export async function hasFeature(
  ctx: DataContext,
  groupId: number,
  feature: GroupFeature,
): Promise<boolean> {
  const [row] = await ctx.tx
    .select({ enabled: groupFeatures.enabled })
    .from(groupFeatures)
    .where(and(eq(groupFeatures.groupId, groupId), eq(groupFeatures.feature, feature)))
    .limit(1);
  return row?.enabled ?? false;
}

/** Every flag set for a group, enabled or not — the operator's view. */
export async function listFeatures(
  ctx: DataContext,
  groupId: number,
): Promise<{ feature: string; enabled: boolean }[]> {
  return ctx.tx
    .select({ feature: groupFeatures.feature, enabled: groupFeatures.enabled })
    .from(groupFeatures)
    .where(eq(groupFeatures.groupId, groupId));
}

/**
 * Turn an experiment on or off for one group. STAFF ONLY — enforced by the
 * `group_features_write` policy in the database, not only by the route, so a
 * future caller that forgets the check still cannot write.
 *
 * Upsert rather than insert-or-update in two statements: two operators acting
 * at once must not race into a duplicate-key error on a table whose whole
 * purpose is a single yes/no per pair.
 */
export async function setFeature(
  ctx: DataContext,
  groupId: number,
  feature: GroupFeature,
  enabled: boolean,
): Promise<void> {
  await ctx.tx
    .insert(groupFeatures)
    .values({ groupId, feature, enabled })
    .onConflictDoUpdate({
      target: [groupFeatures.groupId, groupFeatures.feature],
      set: { enabled, updatedAt: new Date() },
    });
}
