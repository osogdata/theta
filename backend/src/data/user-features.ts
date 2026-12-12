import { and, eq, sql } from "drizzle-orm";
import { userFeatures } from "../db/schema/index.ts";
import { featureOnSql } from "../db/feature-flags.ts";
import type { DataContext } from "./context.ts";

/**
 * Every experiment a site admin can grant to a single person. A closed union
 * over a free-text column, for the reason `GROUP_FEATURES` gives: adding one
 * is a line here, retiring one is deleting the line and its rows.
 */
export const USER_FEATURES = ["news", "channels", "calls", "organisations"] as const;
export type UserFeature = (typeof USER_FEATURES)[number];

function isUserFeature(feature: string): feature is UserFeature {
  return (USER_FEATURES as readonly string[]).includes(feature);
}

/**
 * The experiments this person has been granted — enabled rows only, and only
 * names the application still knows, so a retired experiment whose rows were
 * never deleted cannot reach `Me` and fail its enum — each with whether they
 * have switched it on themselves (OSO-1077).
 *
 * Runs under the caller's RLS (`user_features_read`): a person reads their
 * own rows, staff read anyone's.
 */
export async function listGrantedFeatures(
  ctx: DataContext,
  userId: number,
): Promise<{ feature: UserFeature; optedIn: boolean }[]> {
  const rows = await ctx.tx
    .select({ feature: userFeatures.feature, optedIn: userFeatures.optedIn })
    .from(userFeatures)
    .where(and(eq(userFeatures.userId, userId), eq(userFeatures.enabled, true)))
    .orderBy(userFeatures.feature);
  return rows.filter((r): r is { feature: UserFeature; optedIn: boolean } =>
    isUserFeature(r.feature),
  );
}

/**
 * GRANTED, whether or not the person switched it on: for a grant that is a
 * permission rather than an experiment. `organisations` (drizzle/0210) is
 * one: it lets a verified person make an organisation account while the
 * rollout is a handful of hand-picked organisations.
 */
export async function isGranted(ctx: DataContext, userId: number, feature: UserFeature): Promise<boolean> {
  const rows = await ctx.tx
    .select({ one: sql<number>`1` })
    .from(userFeatures)
    .where(and(eq(userFeatures.userId, userId), eq(userFeatures.feature, feature), eq(userFeatures.enabled, true)))
    .limit(1);
  return rows.length > 0;
}

/** `featureOnSql` as one question. */
export async function isFeatureOn(ctx: DataContext, userId: number, feature: UserFeature): Promise<boolean> {
  const rows = await ctx.tx.execute<{ is_on: boolean }>(sql`SELECT ${featureOnSql(userId, feature)} AS is_on`);
  return [...rows][0]?.is_on === true;
}

/**
 * The PERSON switches a granted experiment on or off for themselves — through
 * `app_set_experiment_opt_in` (drizzle/0106), because the row is staff-only
 * under RLS. False when they hold no grant for it, so nothing changed.
 */
export async function setOptIn(ctx: DataContext, feature: string, on: boolean): Promise<boolean> {
  const rows = await ctx.tx.execute(sql`SELECT app_set_experiment_opt_in(${feature}, ${on}) AS done`);
  return (rows as unknown as { done: boolean }[])[0]?.done === true;
}

/** Every row set for a person, enabled or not — the operator's view. */
export async function listFeatures(
  ctx: DataContext,
  userId: number,
): Promise<{ feature: string; enabled: boolean }[]> {
  return ctx.tx
    .select({ feature: userFeatures.feature, enabled: userFeatures.enabled })
    .from(userFeatures)
    .where(eq(userFeatures.userId, userId));
}

/**
 * Grant or revoke an experiment for one person. STAFF ONLY — enforced by the
 * `user_features_write` policy, not only by the route. An upsert, so two
 * operators acting at once cannot race into a duplicate key.
 *
 * A revoke also switches the person's own opt-in off, so a later re-grant
 * starts off rather than silently back on.
 */
export async function setFeature(
  ctx: DataContext,
  userId: number,
  feature: UserFeature,
  enabled: boolean,
): Promise<void> {
  await ctx.tx
    .insert(userFeatures)
    .values({ userId, feature, enabled })
    .onConflictDoUpdate({
      target: [userFeatures.userId, userFeatures.feature],
      set: { enabled, ...(enabled ? {} : { optedIn: false }), updatedAt: new Date() },
    });
}
