import { and, eq, lt, sql } from "drizzle-orm";
import { peopleListReads } from "../db/schema/index.ts";
import type { DataContext } from "./context.ts";

/** Today in Copenhagen, the day the allowance resets on. */
const TODAY = sql`(now() AT TIME ZONE 'Europe/Copenhagen')::date`;

/**
 * Adds `rows` to the viewer's count of people shown to them today and
 * returns the new total (drizzle/0204). Deletes the viewer's rows from earlier
 * days on the way, so only today's is ever kept.
 *
 * Runs on the PRIMARY (the caller uses `withData`): it writes, and a write in
 * a GET's replica transaction would make the whole page read run twice.
 */
export async function chargePeopleRows(ctx: DataContext, rows: number): Promise<number> {
  const userId = ctx.viewer.id;
  if (userId == null) return 0;
  await ctx.tx
    .delete(peopleListReads)
    .where(and(eq(peopleListReads.userId, userId), lt(peopleListReads.day, TODAY)));
  const [row] = await ctx.tx
    .insert(peopleListReads)
    .values({ userId, day: TODAY, rows })
    .onConflictDoUpdate({
      target: [peopleListReads.userId, peopleListReads.day],
      set: { rows: sql`${peopleListReads.rows} + ${rows}` },
    })
    .returning({ rows: peopleListReads.rows });
  return row?.rows ?? rows;
}

/** Counts from earlier days, of accounts that have listed nobody since (OSO-697). */
export async function deleteOldPeopleReadsForJob(ctx: DataContext, limit: number): Promise<number> {
  const rows = await ctx.tx.execute(sql`
    DELETE FROM people_list_reads WHERE (user_id, day) IN (
      SELECT user_id, day FROM people_list_reads WHERE day < ${TODAY} LIMIT ${limit})
    RETURNING user_id`);
  return rows.length;
}
