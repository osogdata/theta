import { eq } from "drizzle-orm";
import { groupBob } from "../db/schema/index.ts";
import type { DataContext } from "./context.ts";

/**
 * BOB, THE GROUP'S FETA: the group admins' switch (`group_bob`, drizzle/0165).
 * Whether staff granted the experiment at all is `groupFeaturesRepo`'s
 * question; this is only the switch behind it. Both run under the caller's
 * RLS: anyone who may see the group's content reads it, its admins write it.
 */

/** Is Bob switched on for this group? An absent row is off. */
export async function isOn(ctx: DataContext, groupId: number): Promise<boolean> {
  const [row] = await ctx.tx
    .select({ enabled: groupBob.enabled })
    .from(groupBob)
    .where(eq(groupBob.groupId, groupId))
    .limit(1);
  return row?.enabled ?? false;
}

/** Flip the switch. Admins only, by the `group_bob_write` policy. */
export async function setOn(ctx: DataContext, groupId: number, enabled: boolean): Promise<void> {
  await ctx.tx
    .insert(groupBob)
    .values({ groupId, enabled })
    .onConflictDoUpdate({ target: groupBob.groupId, set: { enabled, updatedAt: new Date() } });
}
