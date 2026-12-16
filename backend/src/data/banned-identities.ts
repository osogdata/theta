import { and, eq, inArray, isNotNull, lte, sql } from "drizzle-orm";
import { bannedIdentities, carriedGroupBans, mitidUuidLinks } from "../db/schema/index.ts";
import type { DataContext } from "./context.ts";

/**
 * THE IDENTITIES OF PEOPLE THETA'S STAFF SUSPENDED OR DELETED (drizzle/0187).
 *
 * `banned_identities` holds hashes only, no user id, so a person shut out
 * cannot come back on a new account with the same MitID or CPR number. The
 * hashes never pass through here: the two writers copy them from the person's
 * profile and live grant inside SQL, and the reader answers yes or no. The
 * MitID side takes every identity the account has held
 * (`mitid_identity_history`, drizzle/0211), not only the one it holds now.
 */

export type IdentityKind = "mitid" | "cpr";

/**
 * Record the person's hashes as barred until `until` (`null`: for good).
 * Call it BEFORE `app_delete_account`, which takes the profile and the grant
 * with the account. Platform admins only; the function raises otherwise.
 */
export async function banIdentitiesOf(
  ctx: DataContext,
  userId: number,
  action: "suspended" | "deleted",
  until: Date | null,
): Promise<void> {
  await ctx.tx.execute(
    sql`SELECT app_ban_identities_of(${userId}, ${action}, ${until?.toISOString() ?? null}::timestamptz)`,
  );
}

/**
 * Lifting a suspension takes its rows out. A deletion's stay. An identity
 * another account that is still suspended has held stays barred, until the
 * latest of those suspensions' ends.
 */
export async function liftIdentityBansOf(ctx: DataContext, userId: number): Promise<void> {
  await ctx.tx.execute(sql`SELECT app_lift_identity_bans_of(${userId})`);
}

/** Is this identity barred right now? Answers any viewer, anonymous included. */
export async function isIdentityBanned(
  ctx: DataContext,
  kind: IdentityKind,
  hash: string,
): Promise<boolean> {
  const rows = await ctx.tx.execute<{ banned: boolean }>(
    sql`SELECT app_identity_banned(${kind}, ${hash}) AS banned`,
  );
  return [...rows][0]?.banned === true;
}

/**
 * The nightly purge of drizzle/0202's carried group bans: a timed ban kept
 * past its account's own deletion is forgotten when it ends. A permanent one,
 * and a carried DM block, last until the group or the blocker is deleted
 * (the FKs cascade). SYSTEM CONTEXT ONLY (`withSystemData`).
 */
export async function deleteEndedCarriedBansForJob(
  ctx: DataContext,
  now: Date,
  batchSize: number,
): Promise<number> {
  const batch = ctx.tx
    .select({ id: carriedGroupBans.id })
    .from(carriedGroupBans)
    .where(lte(carriedGroupBans.bannedUntil, now))
    .limit(batchSize);
  const rows = await ctx.tx
    .delete(carriedGroupBans)
    .where(inArray(carriedGroupBans.id, batch))
    .returning({ id: carriedGroupBans.id });
  return rows.length;
}

/**
 * The nightly purge of a suspension's rows once the suspension has ended by
 * time (drizzle/0187, 0211): a row that no longer bars anything is not kept.
 * A deletion's row, and a suspension "until lifted" (`until` NULL), are never
 * touched; a lift takes a suspension's rows out itself. The predicate is on
 * the DELETE as well as the batch, so a row a concurrent suspension has just
 * extended is kept. SYSTEM CONTEXT ONLY (`withSystemData`).
 */
export async function deleteEndedSuspensionBansForJob(
  ctx: DataContext,
  now: Date,
  batchSize: number,
): Promise<number> {
  const ended = and(
    eq(bannedIdentities.action, "suspended"),
    isNotNull(bannedIdentities.until),
    lte(bannedIdentities.until, now),
  );
  const batch = ctx.tx
    .select({ id: bannedIdentities.id })
    .from(bannedIdentities)
    .where(ended)
    .limit(batchSize);
  const rows = await ctx.tx
    .delete(bannedIdentities)
    .where(and(inArray(bannedIdentities.id, batch), ended))
    .returning({ id: bannedIdentities.id });
  return rows.length;
}

/**
 * The nightly purge of `mitid_uuid_links` (drizzle/0220): a link is kept only
 * while some identity table still holds its `sub` hash, so it never outlives
 * the code it belongs to. Run it after the purges above and the bindings'.
 * SYSTEM CONTEXT ONLY (`withSystemData`).
 */
export async function deleteUnusedMitidUuidLinksForJob(ctx: DataContext, batchSize: number): Promise<number> {
  const rows = await ctx.tx.execute(sql`
    DELETE FROM ${mitidUuidLinks}
     WHERE (sub_hash, uuid_hash) IN (
       SELECT l.sub_hash, l.uuid_hash
         FROM ${mitidUuidLinks} l
        WHERE NOT EXISTS (SELECT 1 FROM user_profiles p WHERE p.mitid_cpr_hash = l.sub_hash)
          AND NOT EXISTS (SELECT 1 FROM mitid_bindings b WHERE b.cpr_hash = l.sub_hash)
          AND NOT EXISTS (SELECT 1 FROM mitid_identity_history h WHERE h.mitid_cpr_hash = l.sub_hash)
          AND NOT EXISTS (SELECT 1 FROM banned_identities i WHERE i.kind = 'mitid' AND i.hash = l.sub_hash)
          AND NOT EXISTS (SELECT 1 FROM carried_group_bans g WHERE g.mitid_hash = l.sub_hash)
          AND NOT EXISTS (SELECT 1 FROM carried_dm_blocks d WHERE d.mitid_hash = l.sub_hash)
        LIMIT ${batchSize})
    RETURNING sub_hash`);
  return [...rows].length;
}
