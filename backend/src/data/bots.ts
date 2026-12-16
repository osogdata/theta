import { eq, sql } from "drizzle-orm";
import { forgetSessionsOf } from "../auth/session-cache.ts";
import { groupBots, users } from "../db/schema/index.ts";
import type { DataContext } from "./context.ts";

/**
 * ============================================================================
 * THE `group_bots` REPOSITORY
 * ============================================================================
 *
 * `group_bots` only — the account/profile/membership rows a bot also needs
 * are `authRepo`'s (`createUser`, `ensureProfile`, `createMembership`), and
 * orchestrating all four in one transaction is `modules/bots/lifecycle.ts`'s
 * job, not this file's: repositories do not import each other (nothing in
 * `src/data` does), the same reason `data/content.ts#insertPost` does not
 * call `data/dms.ts` — composition lives one layer up.
 *
 * `group_bots` carries RLS (`app_can_see_group_content(group_id) OR
 * app_is_staff()`), which the calling admin already satisfies as a member of
 * their own group, so `RETURNING` is safe here — unlike `groups` itself,
 * there is no "the creator isn't a member yet" problem.
 *
 * ONE EXCEPTION TO "`group_bots` ONLY": `countRecentBotReplies`, at the
 * bottom, reads `posts` and `messages` too. The platform-wide bot-reply rate
 * limit is inherently cross-table (decided: one limit spanning both surfaces,
 * not per-surface), and "bot activity" is this file's domain even when the
 * rows it counts live in someone else's table — the alternative was a fifth
 * repository file for one query.
 */

export interface GroupBotRow {
  id: number;
  groupId: number;
  botUserId: number;
  name: string | null;
  personaText: string;
  enabled: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const groupBotColumns = {
  id: groupBots.id,
  groupId: groupBots.groupId,
  botUserId: groupBots.botUserId,
  personaText: groupBots.personaText,
  enabled: groupBots.enabled,
  createdAt: groupBots.createdAt,
  updatedAt: groupBots.updatedAt,
};

export async function findGroupBot(
  ctx: DataContext,
  groupId: number,
): Promise<GroupBotRow | null> {
  const rows = await ctx.tx
    .select({ ...groupBotColumns, name: users.name })
    .from(groupBots)
    .innerJoin(users, eq(users.id, groupBots.botUserId))
    .where(eq(groupBots.groupId, groupId))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * The reverse of `findGroupBot` — by the bot's OWN account id, not the
 * group's. `modules/llm-bot/job.ts` is the one caller: a job payload
 * carries `botUserId` (both trigger kinds do, feed and DM alike), never a
 * `groupId` it would have to re-derive for the DM case.
 */
export async function findGroupBotByUserId(
  ctx: DataContext,
  botUserId: number,
): Promise<GroupBotRow | null> {
  const rows = await ctx.tx
    .select({ ...groupBotColumns, name: users.name })
    .from(groupBots)
    .innerJoin(users, eq(users.id, groupBots.botUserId))
    .where(eq(groupBots.botUserId, botUserId))
    .limit(1);
  return rows[0] ?? null;
}

/** The enabled bot's `users.id` for this group, or `null` — the mention-trigger lookup. */
export async function findEnabledBotUserId(
  ctx: DataContext,
  groupId: number,
): Promise<number | null> {
  const rows = await ctx.tx
    .select({ botUserId: groupBots.botUserId, enabled: groupBots.enabled })
    .from(groupBots)
    .where(eq(groupBots.groupId, groupId))
    .limit(1);
  const row = rows[0];
  return row && row.enabled ? row.botUserId : null;
}

/**
 * The `group_bots` row only — the caller has already created `botUserId`'s
 * account (`authRepo.createUser`). `null` on a double-submit racing the
 * unique index on `group_id`, exactly `authRepo.createGroupInviteLink`'s
 * shape ("at most one X per group", `onConflictDoNothing` + re-read, no
 * `Idempotency-Key` needed) — the caller re-reads with `findGroupBot` either
 * way.
 */
export async function insertGroupBot(
  ctx: DataContext,
  input: { groupId: number; botUserId: number; personaText: string; createdById: number },
): Promise<{ id: number } | null> {
  const rows = await ctx.tx
    .insert(groupBots)
    .values({
      groupId: input.groupId,
      botUserId: input.botUserId,
      personaText: input.personaText,
      createdById: input.createdById,
    })
    .onConflictDoNothing()
    .returning({ id: groupBots.id });
  return rows[0] ?? null;
}

export interface GroupBotPatch {
  name?: string;
  personaText?: string;
}

/**
 * `name` writes `users.first_name` directly — there is no `PATCH /users/{id}`
 * for an admin to rename someone else's account, and there shouldn't be one
 * just for this: the bot's persona-editing route is the only place a name
 * this specific gets set.
 */
export async function updateGroupBot(
  ctx: DataContext,
  groupId: number,
  botUserId: number,
  patch: GroupBotPatch,
): Promise<void> {
  if (patch.name !== undefined) {
    await ctx.tx.update(users).set({ firstName: patch.name }).where(eq(users.id, botUserId));
    forgetSessionsOf(ctx.tx, botUserId);
  }
  if (patch.personaText !== undefined) {
    await ctx.tx
      .update(groupBots)
      .set({ personaText: patch.personaText })
      .where(eq(groupBots.groupId, groupId));
  }
}

export async function setGroupBotEnabled(
  ctx: DataContext,
  groupId: number,
  enabled: boolean,
): Promise<void> {
  await ctx.tx.update(groupBots).set({ enabled }).where(eq(groupBots.groupId, groupId));
}

/**
 * Bot-authored posts + messages, combined, since `since` — the platform-wide
 * rate limit's rolling-window count (`modules/llm-bot/rate-limit.ts`). Same
 * shape as `modules/dms/limits.ts`'s per-action caps: no new table, a
 * `count(*)` over already-indexed `created_at` columns — `users_is_bot_idx`
 * (`db/schema/users.ts`) is what makes both joins cheap. Spans BOTH tables
 * because the limit is platform-wide across both surfaces, not per-surface
 * or per-group (decided — see the grilling session this feature came out of).
 */
export async function countRecentBotReplies(ctx: DataContext, since: Date): Promise<number> {
  const rows = await ctx.tx.execute<{ total: string | number }>(sql`
    SELECT (
      (SELECT count(*) FROM posts p JOIN users u ON u.id = p.author_id
        WHERE u.is_bot AND p.created_at >= ${since.toISOString()})
      +
      (SELECT count(*) FROM messages m JOIN users u ON u.id = m.author_id
        WHERE u.is_bot AND m.created_at >= ${since.toISOString()})
    ) AS total
  `);
  return Number(rows[0]?.total ?? 0);
}
