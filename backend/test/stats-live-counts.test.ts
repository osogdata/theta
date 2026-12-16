import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { snapshotDailyStats } from "../src/data/daily-stats.ts";
import { closeSystemData, withSystemData } from "../src/data/notifications.ts";
import { admin, closeFactories, createGroup, createUser } from "./factories.ts";

/**
 * drizzle/0173: `stats.live_counts()` (the Slack bot's "Lige nu" line), and
 * load-test accounts and groups left out of the counts, live and nightly.
 *
 * The suite truncates every table before this file, so "every user" is the
 * users this file makes.
 */

interface Live {
  users_total: number;
  signups_today: number;
  active_today: number;
  active_now: number;
}

const live = async (): Promise<Live> => {
  const [r] = await admin<Live[]>`
    SELECT users_total, signups_today, active_today, active_now FROM stats.live_counts()`;
  return r!;
};

beforeAll(async () => {
  // Counted: an old member seen just now, one seen earlier today, one not
  // seen today, and one who signed up today.
  const seenNow = await createUser();
  const seenToday = await createUser();
  const notToday = await createUser();
  await createUser(); // signed up now (created_at default now())
  await admin`UPDATE users SET created_at = now() - interval '30 days'
               WHERE id IN (${seenNow.id}, ${seenToday.id}, ${notToday.id})`;
  await admin`UPDATE users SET last_seen_at = now() WHERE id = ${seenNow.id}`;
  // "Earlier today" without crossing midnight in Copenhagen whenever the
  // suite runs: halfway between that midnight and now.
  await admin`UPDATE users SET last_seen_at =
                (SELECT m + (now() - m) / 2
                   FROM (SELECT (now() AT TIME ZONE 'Europe/Copenhagen')::date
                                  AT TIME ZONE 'Europe/Copenhagen' AS m) x)
               WHERE id = ${seenToday.id}`;
  await admin`UPDATE users SET last_seen_at = now() - interval '3 days' WHERE id = ${notToday.id}`;

  // Not counted, though all of them signed up and were seen just now.
  const bot = await createUser({ isBot: true });
  const reviewer = await createUser();
  await admin`UPDATE users SET review_account = true WHERE id = ${reviewer.id}`;
  const deleted = await createUser({ deletedAt: new Date() });
  const synthetic = await createUser({ email: "Delivered+LT7@Resend.dev" });
  for (const u of [bot, reviewer, deleted, synthetic]) {
    await admin`UPDATE users SET last_seen_at = now() WHERE id = ${u.id}`;
  }

  await createGroup({ name: "Rigtig gruppe" });
  await createGroup({ name: "[loadtest] Gruppe 1" });
});

afterAll(async () => {
  await closeSystemData();
  await closeFactories();
});

describe("stats.live_counts()", () => {
  it("counts members as of now, without bots, review, deleted or load-test accounts", async () => {
    expect(await live()).toEqual({
      users_total: 4,
      signups_today: 1,
      active_today: 2,
      active_now: 1,
    });
  });

  it("is the stats reader's to call, and nobody else's", async () => {
    const [r] = await admin<{ reader: boolean; app: boolean; anyone: boolean }[]>`
      SELECT has_function_privilege('theta_stats_reader', 'stats.live_counts()', 'EXECUTE') AS reader,
             has_function_privilege('theta_app', 'stats.live_counts()', 'EXECUTE') AS app,
             has_function_privilege('public', 'stats.live_counts()', 'EXECUTE') AS anyone`;
    expect(r).toEqual({ reader: true, app: false, anyone: false });
  });

  it("is SECURITY DEFINER with a pinned search_path", async () => {
    const [r] = await admin<{ secdef: boolean; config: string[] }[]>`
      SELECT p.prosecdef AS secdef, p.proconfig AS config
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'stats' AND p.proname = 'live_counts'`;
    expect(r!.secdef).toBe(true);
    expect(r!.config).toContain("search_path=public, pg_temp");
  });
});

describe("the nightly snapshot leaves load tests out", () => {
  it("counts neither load-test accounts nor [loadtest] groups", async () => {
    const [d] = await admin<{ d: string }[]>`SELECT current_date::text AS d`;
    await withSystemData((ctx) => snapshotDailyStats(ctx, d!.d));
    const [row] = await admin<{ users_total: number; signups: number; groups_total: number }[]>`
      SELECT users_total, signups, groups_total FROM stats.daily_stats WHERE day = ${d!.d}::date`;
    // 4 members (none of the bot, review, deleted, synthetic), 1 of them
    // signed up today; 1 real group.
    expect(row).toEqual({ users_total: 4, signups: 1, groups_total: 1 });
  });
});
