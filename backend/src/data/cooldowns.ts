import { and, desc, eq, gt, inArray, lt, sql } from "drizzle-orm";
import { cooldownResets, mitidBindings, users } from "../db/schema/index.ts";
import { forgetSessionsOf } from "../auth/session-cache.ts";
import { nameChangeAvailableAt } from "../modules/auth/name-cooldown.ts";
import type { DataContext } from "./context.ts";

/**
 * THE TWO 30-DAY WAITS (drizzle/0193): moving a MitID to another account, and
 * changing one's name. The name's is enforced in `authRepo.setUserName`; the
 * MitID's by `app_mitid_move_available_at`, whose bookkeeping is a trigger on
 * `user_profiles`, so nothing here writes a binding.
 */

export const MITID_MOVE_COOLDOWN_DAYS = 30;
const DAY_MS = 86_400_000;

export type CooldownKind = "name" | "mitid_move";

/**
 * When the identity `cprHash` may next be bound to `userId`, or `null` when it
 * may now. Answers any viewer, anonymous included (the takeover runs as one),
 * and says nothing but a time.
 */
export async function mitidMoveAvailableAt(
  ctx: DataContext,
  cprHash: string,
  userId: number,
): Promise<Date | null> {
  const rows = await ctx.tx.execute<{ at: string | Date | null }>(
    sql`SELECT app_mitid_move_available_at(${cprHash}, ${userId}) AS at`,
  );
  const at = [...rows][0]?.at ?? null;
  return at == null ? null : new Date(at);
}

/** A person's two waits and the staff resets of them, for `/admin`. Platform admins only (RLS). */
export async function cooldownsOf(
  ctx: DataContext,
  userId: number,
  now: Date = new Date(),
): Promise<{
  nameAvailableAt: Date | null;
  mitidMoveAvailableAt: Date | null;
  resets: { kind: CooldownKind; note: string; resetById: number | null; createdAt: Date }[];
}> {
  const since = new Date(now.getTime() - MITID_MOVE_COOLDOWN_DAYS * DAY_MS);
  const [named, moved, resets] = await Promise.all([
    ctx.tx.select({ at: users.nameChangedAt }).from(users).where(eq(users.id, userId)).limit(1),
    ctx.tx
      .select({ at: mitidBindings.movedAt })
      .from(mitidBindings)
      .where(and(eq(mitidBindings.userId, userId), gt(mitidBindings.movedAt, since)))
      .orderBy(desc(mitidBindings.movedAt))
      .limit(1),
    ctx.tx
      .select({
        kind: cooldownResets.kind,
        note: cooldownResets.note,
        resetById: cooldownResets.resetById,
        createdAt: cooldownResets.createdAt,
      })
      .from(cooldownResets)
      .where(eq(cooldownResets.userId, userId))
      .orderBy(desc(cooldownResets.createdAt))
      .limit(20),
  ]);
  const movedAt = moved[0]?.at ?? null;
  return {
    nameAvailableAt: nameChangeAvailableAt(named[0]?.at ?? null, now),
    mitidMoveAvailableAt: movedAt ? new Date(movedAt.getTime() + MITID_MOVE_COOLDOWN_DAYS * DAY_MS) : null,
    resets: resets.map((r) => ({ ...r, kind: r.kind as CooldownKind })),
  };
}

/**
 * Lift a wait now, and record who did and why; `false`, and nothing recorded,
 * when this account has no such wait running. The MitID one is lifted on the
 * identity the person holds or last held (`mitid_bindings.user_id`), so a
 * reset on some other account of theirs lifts nothing and must not be logged
 * as if it had. Platform admins only (RLS on both tables).
 */
export async function resetCooldown(
  ctx: DataContext,
  input: { userId: number; kind: CooldownKind; note: string; resetById: number },
  now: Date = new Date(),
): Promise<boolean> {
  const since = new Date(now.getTime() - MITID_MOVE_COOLDOWN_DAYS * DAY_MS);
  const lifted =
    input.kind === "name"
      ? await ctx.tx
          .update(users)
          .set({ nameChangedAt: null })
          .where(and(eq(users.id, input.userId), gt(users.nameChangedAt, since)))
          .returning({ id: users.id })
      : await ctx.tx
          .update(mitidBindings)
          .set({ movedAt: null })
          .where(and(eq(mitidBindings.userId, input.userId), gt(mitidBindings.movedAt, since)))
          .returning({ id: mitidBindings.userId });
  if (lifted.length === 0) return false;
  if (input.kind === "name") forgetSessionsOf(ctx.tx, input.userId);
  await ctx.tx.insert(cooldownResets).values(input);
  return true;
}

/**
 * The nightly purge: an identity unbound more than 30 days ago is forgotten,
 * as the privacy policy says. SYSTEM CONTEXT ONLY (`withSystemData`).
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
