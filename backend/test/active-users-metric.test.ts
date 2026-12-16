import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { activeUserCounts } from "../src/data/daily-stats.ts";
import { closeSystemData, withSystemData } from "../src/data/notifications.ts";
import { registry, setActiveUsersSource } from "../src/lib/metrics.ts";
import { admin, closeFactories, createUser } from "./factories.ts";

/**
 * `theta_active_users{window}`: people seen per window, for the launch on
 * 2026-12-04. Counted from `users.last_seen_at` like daily_stats counts its
 * `active_*` (no bots, no review accounts, no deleted accounts).
 *
 * The suite truncates every table before this file, so "every user" is the
 * users this file makes.
 */

const seenAgo = async (id: number, ago: string | null): Promise<void> => {
  if (ago === null) await admin`UPDATE users SET last_seen_at = NULL WHERE id = ${id}`;
  else await admin`UPDATE users SET last_seen_at = now() - ${ago}::interval WHERE id = ${id}`;
};

beforeAll(async () => {
  // One person per window edge: in 2m, in 5m, in 15m, in 60m, and outside.
  await seenAgo((await createUser()).id, "30 seconds");
  await seenAgo((await createUser()).id, "4 minutes");
  await seenAgo((await createUser()).id, "10 minutes");
  await seenAgo((await createUser()).id, "45 minutes");
  await seenAgo((await createUser()).id, "2 hours");
  await seenAgo((await createUser()).id, null);

  // Seen just now, and none of them counts.
  const bot = await createUser({ isBot: true });
  const reviewer = await createUser();
  await admin`UPDATE users SET review_account = true WHERE id = ${reviewer.id}`;
  const deleted = await createUser({ deletedAt: new Date() });
  for (const u of [bot, reviewer, deleted]) await seenAgo(u.id, "10 seconds");

  // Load test accounts (resend.dev): counted, but as `synthetic`.
  await seenAgo((await createUser({ email: "delivered+lt1@resend.dev" })).id, "30 seconds");
  await seenAgo((await createUser({ email: "Delivered+LT2@Resend.dev" })).id, "20 minutes");
});

const byKey = (rows: { kind: string; window: string; count: number }[]) =>
  Object.fromEntries(rows.map((r) => [`${r.kind}/${r.window}`, r.count]));

afterAll(async () => {
  setActiveUsersSource(undefined);
  await closeSystemData();
  await closeFactories();
});

describe("active user counts", () => {
  it("counts people per window and kind, each window including the narrower ones", async () => {
    expect(byKey(await withSystemData((ctx) => activeUserCounts(ctx)))).toEqual({
      "member/2m": 1,
      "member/5m": 2,
      "member/15m": 3,
      "member/60m": 4,
      "synthetic/2m": 1,
      "synthetic/5m": 1,
      "synthetic/15m": 1,
      "synthetic/60m": 2,
    });
  });

  it("is exported as theta_active_users once a source is set, and not before", async () => {
    setActiveUsersSource(undefined);
    expect(await registry.metrics()).not.toContain("theta_active_users{");

    setActiveUsersSource(() => withSystemData((ctx) => activeUserCounts(ctx)));
    const metrics = await registry.metrics();
    expect(metrics).toContain('theta_active_users{kind="member",window="2m"} 1');
    expect(metrics).toContain('theta_active_users{kind="member",window="60m"} 4');
    expect(metrics).toContain('theta_active_users{kind="synthetic",window="2m"} 1');
    expect(metrics).toContain('theta_active_users{kind="synthetic",window="60m"} 2');
  });
});
