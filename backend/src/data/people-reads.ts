import { and, eq, lt, sql } from "drizzle-orm";
import { peopleListReads } from "../db/schema/index.ts";
import type { DataContext } from "./context.ts";

/** Today in Copenhagen, the day the allowance resets on. */
const TODAY = sql`(now() AT TIME ZONE 'Europe/Copenhagen')::date`;

/**
 * Adds `rows` to the viewer's count of people read off member lists today and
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
