import { and, desc, eq, inArray, lt, or, sql } from "drizzle-orm";
import { cooldownResets, mitidBindings, userProfiles, users } from "../db/schema/index.ts";
import { forgetSessionsOf } from "../auth/session-cache.ts";
import type { DataContext } from "./context.ts";

/**
 * ONE MITID, ONE ACCOUNT; ONE FREE NAME CHANGE (drizzle/0201), and what
 * Theta's support may do about either on /admin.
 *
 * A MitID identity never moves between accounts: the trigger on
 * `user_profiles` refuses to bind an identity whose `mitid_bindings` row
 * names another account or a deleted one, and `mitidBoundElsewhere` is the
 * routes' pre-check of the same rule. Support frees an identity with
 * `releaseMitid`. A name change is counted on `users.name_changes_left`
 * (`authRepo.setUserName` spends it); support gives one more with
 * `grantNameChange`. Both actions are logged in `cooldown_resets`.
 */

/** How long a self-deleted or unbound identity's row is kept before the nightly purge forgets it. */
export const MITID_BINDING_KEPT_DAYS = 30;

export type SupportActionKind = "name_change" | "mitid_release";

/** The log's kinds as the wire names them; 0196's 'mitid_move' lifts are not shown. */
const KIND_OF_ROW: Record<string, SupportActionKind | undefined> = {
  name: "name_change",
  mitid_release: "mitid_release",
};

/**
 * Is the identity `cprHash` bound to an account other than `userId`, or kept
 * for one that deleted itself? Answers any viewer, anonymous included, and
 * says nothing but yes or no.
 */
export async function mitidBoundElsewhere(ctx: DataContext, cprHash: string, userId: number): Promise<boolean> {
  const rows = await ctx.tx.execute<{ elsewhere: boolean }>(
    sql`SELECT app_mitid_bound_elsewhere(${cprHash}, ${userId}) AS elsewhere`,
  );
  return [...rows][0]?.elsewhere === true;
}

/** A person's free name changes left, and what support did for them (the last 20), for `/admin`. Platform admins only (RLS). */
export async function supportStateOf(
  ctx: DataContext,
  userId: number,
): Promise<{
  nameChangesLeft: number;
  log: { kind: SupportActionKind; note: string | null; byId: number | null; createdAt: Date }[];
}> {
  const [user, rows] = await Promise.all([
    ctx.tx.select({ left: users.nameChangesLeft }).from(users).where(eq(users.id, userId)).limit(1),
    ctx.tx
      .select({
        kind: cooldownResets.kind,
        note: cooldownResets.note,
        byId: cooldownResets.resetById,
        createdAt: cooldownResets.createdAt,
      })
      .from(cooldownResets)
      .where(and(eq(cooldownResets.userId, userId), inArray(cooldownResets.kind, Object.keys(KIND_OF_ROW))))
      .orderBy(desc(cooldownResets.createdAt))
      .limit(20),
  ]);
  return {
    nameChangesLeft: user[0]?.left ?? 0,
    log: rows.flatMap((r) => {
      const kind = KIND_OF_ROW[r.kind];
      return kind ? [{ ...r, kind }] : [];
    }),
  };
}

/** "Giv et ekstra navneskift": one more name change, logged with who and why. Platform admins only (RLS). */
export async function grantNameChange(
  ctx: DataContext,
  input: { userId: number; note: string | null; byId: number },
): Promise<void> {
  await ctx.tx
    .update(users)
    .set({ nameChangesLeft: sql`${users.nameChangesLeft} + 1` })
    .where(eq(users.id, input.userId));
  forgetSessionsOf(ctx.tx, input.userId);
  await ctx.tx.insert(cooldownResets).values({
    userId: input.userId,
    kind: "name",
    note: input.note,
    resetById: input.byId,
  });
}

/**
 * The identity this account holds, or its binding row still names (an
 * unbind before drizzle/0201), or `null`: what "Frigiv MitID" would free.
 */
export async function mitidHashHeldBy(ctx: DataContext, userId: number): Promise<string | null> {
  const [profile] = await ctx.tx
    .select({ hash: userProfiles.mitidCprHash })
    .from(userProfiles)
    .where(eq(userProfiles.userId, userId))
    .limit(1);
  if (profile?.hash) return profile.hash;
  const [row] = await ctx.tx
    .select({ hash: mitidBindings.cprHash })
    .from(mitidBindings)
    .where(eq(mitidBindings.userId, userId))
    .limit(1);
  return row?.hash ?? null;
}

/**
 * "FRIGIV MITID": the account loses its MitID verification, and with it a
 * confirmed name from MitID (the 0199 trigger), and the identity's row is
 * deleted, so the identity may bind to another account at once. Logged with
 * who and why. The account's `mitid_identity_history` (drizzle/0210) keeps
 * the hash, so a later staff suspension or deletion of the account still
 * bars it. The caller has refused a staff-banned identity. `false`, and
 * nothing logged, when the account holds no identity. Platform admins only
 * (RLS on `mitid_bindings`; staff may write any profile).
 */
export async function releaseMitid(
  ctx: DataContext,
  input: { userId: number; cprHash: string; note: string | null; byId: number },
): Promise<boolean> {
  await ctx.tx
    .update(userProfiles)
    .set({ verifiedAt: null, mitidCprHash: null, mitidUuid: null })
    .where(
      and(
        eq(userProfiles.userId, input.userId),
        sql`(${userProfiles.verifiedAt} IS NOT NULL OR ${userProfiles.mitidCprHash} IS NOT NULL)`,
      ),
    );
  const freed = await ctx.tx
    .delete(mitidBindings)
    .where(or(eq(mitidBindings.cprHash, input.cprHash), eq(mitidBindings.userId, input.userId)))
    .returning({ cprHash: mitidBindings.cprHash });
  forgetSessionsOf(ctx.tx, input.userId);
  if (freed.length === 0) return false;
  await ctx.tx.insert(cooldownResets).values({
    userId: input.userId,
    kind: "mitid_release",
    note: input.note,
    resetById: input.byId,
  });
  return true;
}

/**
 * The nightly purge: an identity unbound more than 30 days ago (its account
 * deleted itself, or it was unbound before drizzle/0201) is forgotten, as
 * the privacy policy says, and may then verify a new account. SYSTEM
 * CONTEXT ONLY (`withSystemData`).
 */
export async function deleteUnboundMitidBindingsForJob(
  ctx: DataContext,
  cutoff: Date,
  batchSize: number,
): Promise<number> {
  const batch = ctx.tx
    .select({ cprHash: mitidBindings.cprHash })
    .from(mitidBindings)
    .where(lt(mitidBindings.unboundAt, cutoff))
    .limit(batchSize);
  const rows = await ctx.tx
    .delete(mitidBindings)
    .where(inArray(mitidBindings.cprHash, batch))
    .returning({ cprHash: mitidBindings.cprHash });
  return rows.length;
}
