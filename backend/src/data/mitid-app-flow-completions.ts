import { and, eq, lt, sql } from "drizzle-orm";
import { mitidAppFlowCompletions as completions } from "../db/schema/index.ts";
import { lockActor, LockScope, type DataContext } from "./context.ts";

/** Hold the member lock through exchange and binding. A concurrent retry on
 * another replica then sees the committed receipt, or no row after rollback. */
export async function lockAndFind(ctx: DataContext, userId: number, stateHash: string) {
  await lockActor(ctx, LockScope.mitidCompletion, userId);
  const [receipt] = await ctx.tx.select().from(completions)
    .where(and(eq(completions.userId, userId), eq(completions.stateHash, stateHash)));
  return receipt;
}

export async function record(ctx: DataContext, receipt: typeof completions.$inferInsert): Promise<void> {
  await ctx.tx.insert(completions).values(receipt);
}

/** Replay checks the state's own expiry. Retain through its 15 minutes plus clock skew. */
export async function purgeExpiredForJob(ctx: DataContext): Promise<void> {
  await ctx.tx.delete(completions).where(lt(completions.createdAt, sql`now() - interval '16 minutes'`));
}
