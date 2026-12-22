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
  return (await charge(ctx, { rows, searchRows: 0 }))?.rows ?? rows;
}

/** The same for people found by searching: an allowance of its own (drizzle/0226). */
export async function chargePeopleSearchRows(ctx: DataContext, searchRows: number): Promise<number> {
  return (await charge(ctx, { rows: 0, searchRows }))?.searchRows ?? searchRows;
}

async function charge(ctx: DataContext, add: { rows: number; searchRows: number }) {
  const userId = ctx.viewer.id;
  if (userId == null) return { rows: 0, searchRows: 0 };
  await ctx.tx
    .delete(peopleListReads)
    .where(and(eq(peopleListReads.userId, userId), lt(peopleListReads.day, TODAY)));
  const [row] = await ctx.tx
    .insert(peopleListReads)
    .values({ userId, day: TODAY, ...add })
    .onConflictDoUpdate({
      target: [peopleListReads.userId, peopleListReads.day],
      set: {
        rows: sql`${peopleListReads.rows} + ${add.rows}`,
        searchRows: sql`${peopleListReads.searchRows} + ${add.searchRows}`,
      },
    })
    .returning({ rows: peopleListReads.rows, searchRows: peopleListReads.searchRows });
  return row;
}
