import { sql } from "drizzle-orm";
import type { DataContext } from "./context.ts";

/**
 * The nightly row in `daily_stats` (drizzle/0159) for `day` (`YYYY-MM-DD`, a
 * Copenhagen date), with the active-user counts measured now. An upsert, so a
 * retried job overwrites its own row.
 *
 * SYSTEM CONTEXT ONLY (`withSystemData`): `theta_app` has no grant on the
 * table or the function, and the counts must not depend on a viewer.
 */
export async function snapshotDailyStats(ctx: DataContext, day: string): Promise<void> {
  await ctx.tx.execute(sql`SELECT app_snapshot_daily_stats(${day}::date, true)`);
}

/**
 * WINDOWS FOR `theta_active_users` (src/lib/metrics.ts), the launch's "how many
 * are here right now". `users.last_seen_at` is stamped at most once a minute
 * per member, on any authenticated request (`USER_TOUCH_INTERVAL_MS` in
 * src/auth/session.ts), so two minutes is the shortest window that does not
 * undercount, and it reads as "has the app open". Five and fifteen smooth it.
 */
export const ACTIVE_WINDOWS = ["2m", "5m", "15m", "60m"] as const;
export type ActiveWindow = (typeof ACTIVE_WINDOWS)[number];

/**
 * WHO IS COUNTED AS WHAT. `synthetic` is the launch load test's seeded
 * accounts (theta-internal loadtest/2026-12-04-launch/lib.ts): every one has an
 * address at `resend.dev`, Resend's test sink, which no member can receive
 * mail at, so no member is ever one. They are counted apart, not dropped: the
 * capacity alerts want EVERYBODY (a test user costs what a member costs), the
 * "new record" alert wants members only, or a load test sets a record nobody
 * real will beat for the next fourteen days.
 */
export type ActiveKind = "member" | "synthetic";

export interface ActiveCount {
  kind: ActiveKind;
  window: ActiveWindow;
  count: number;
}

/**
 * People seen within each window, per kind, counted like
 * `app_snapshot_daily_stats` (drizzle/0159) counts its `active_*`: no bots,
 * no app-review accounts, no deleted accounts. ONE scan of the
 * `users_last_seen_at_idx` range for the widest window. Every (kind, window)
 * is returned, at 0 when nobody, so a series reads 0 rather than vanishing.
 *
 * SYSTEM CONTEXT ONLY (`withSystemData`): a count over every member is not
 * something any viewer may read through RLS.
 */
export async function activeUserCounts(ctx: DataContext): Promise<ActiveCount[]> {
  const rows = await ctx.tx.execute<{
    synthetic: boolean;
    w2: number;
    w5: number;
    w15: number;
    w60: number;
  }>(sql`
    SELECT lower(email) LIKE '%@resend.dev' AS synthetic,
           count(*) FILTER (WHERE last_seen_at > now() - interval '2 minutes')::int  AS w2,
           count(*) FILTER (WHERE last_seen_at > now() - interval '5 minutes')::int  AS w5,
           count(*) FILTER (WHERE last_seen_at > now() - interval '15 minutes')::int AS w15,
           count(*)::int AS w60
      FROM users
     WHERE last_seen_at > now() - interval '60 minutes'
       AND deleted_at IS NULL AND NOT is_bot AND NOT review_account
     GROUP BY 1`);
  const out: ActiveCount[] = [];
  for (const kind of ["member", "synthetic"] as const) {
    const r = [...rows].find((x) => x.synthetic === (kind === "synthetic"));
    out.push(
      { kind, window: "2m", count: Number(r?.w2 ?? 0) },
      { kind, window: "5m", count: Number(r?.w5 ?? 0) },
      { kind, window: "15m", count: Number(r?.w15 ?? 0) },
      { kind, window: "60m", count: Number(r?.w60 ?? 0) },
    );
  }
  return out;
}
