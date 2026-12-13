import { and, count, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { groups, memberships, personalInviteLinks, users } from "../db/schema/index.ts";
import type { DataContext } from "./context.ts";

/**
 * PERSONAL INVITATION LINKS — OSO-454 (drizzle/0087 has the model).
 *
 * Two kinds of reader, two kinds of access:
 *
 *  · THE CREATOR reads and writes their own rows through the table, under
 *    `personal_invite_links_own` (creator only). Every function here that
 *    takes a link id ALSO says `created_by_id = viewer`, so a missing policy
 *    would not widen it.
 *  · THE HOLDER of a link — anonymous, or anybody signed in — never touches
 *    the table: `app_personal_invite_link_by_token_hash` and
 *    `app_personal_invite_link_groups` are the whole of what they may learn.
 */

export interface MyInviteLinkRow {
  id: number;
  label: string | null;
  /** What the person opening the link reads (drizzle/0176). */
  message: string | null;
  /** What the link recommends NOW, in order — see `app_personal_invite_link_groups`. */
  groups: { id: number; name: string }[];
  createdAt: Date;
  /** ACTIVATED accounts only; a submitted form is not somebody it brought in. */
  signupCount: number;
  /** OSO-1271: whether an activation through it tells the creator. */
  notifySignups: boolean;
}

/** The creator's live links, newest first. Deactivated ones are gone from it. */
export async function listMyLinks(ctx: DataContext, creatorId: number): Promise<MyInviteLinkRow[]> {
  const rows = await ctx.tx
    .select({
      id: personalInviteLinks.id,
      label: personalInviteLinks.label,
      message: personalInviteLinks.message,
      // The outer column spelled out, for the reason `findLiveGroupInviteLink`
      // gives: a bare `"id"` binds to the nearest table that has one.
      groups: sql<{ id: number; name: string }[]>`(
        SELECT coalesce(json_agg(json_build_object('id', g.id, 'name', g.name) ORDER BY f.ord), '[]')
          FROM app_personal_invite_link_groups(personal_invite_links.id) WITH ORDINALITY f(group_id, ord)
          JOIN groups g ON g.id = f.group_id)`,
      createdAt: personalInviteLinks.createdAt,
      notifySignups: personalInviteLinks.notifySignups,
      signupCount: sql<number>`(
        SELECT count(*) FROM users u
         WHERE u.invite_link_id = personal_invite_links.id AND u.active)`,
    })
    .from(personalInviteLinks)
    .where(and(eq(personalInviteLinks.createdById, creatorId), isNull(personalInviteLinks.revokedAt)))
    .orderBy(desc(personalInviteLinks.createdAt), desc(personalInviteLinks.id));
  return rows.map((r) => ({
    ...r,
    groups: r.groups.map((g) => ({ id: Number(g.id), name: g.name })),
    signupCount: Number(r.signupCount),
  }));
}

/**
 * Insert the row so the id exists to derive the token from, then the caller
 * writes the real hash in the same transaction — `createGroupInviteLink`'s
 * two-statement dance, for the same reason.
 */
export async function createLink(
  ctx: DataContext,
  input: {
    createdById: number;
    label: string | null;
    message: string | null;
    groupIds: number[];
    notifySignups: boolean;
    placeholderHash: string;
  },
): Promise<{ id: number }> {
  const rows = await ctx.tx
    .insert(personalInviteLinks)
    .values({
      createdById: input.createdById,
      label: input.label,
      message: input.message,
      groupIds: input.groupIds,
      notifySignups: input.notifySignups,
      tokenHash: input.placeholderHash,
    })
    .returning({ id: personalInviteLinks.id });
  const row = rows[0];
  if (!row) throw new Error("personal invite link insert returned no row");
  return row;
}

export async function setTokenHash(ctx: DataContext, linkId: number, tokenHash: string): Promise<void> {
  await ctx.tx
    .update(personalInviteLinks)
    .set({ tokenHash })
    .where(eq(personalInviteLinks.id, linkId));
}

/** For re-deriving the share URL only (`liveLinkToken`). Never serialize it. */
export async function tokenHash(ctx: DataContext, linkId: number): Promise<string | null> {
  const rows = await ctx.tx
    .select({ tokenHash: personalInviteLinks.tokenHash })
    .from(personalInviteLinks)
    .where(eq(personalInviteLinks.id, linkId))
    .limit(1);
  return rows[0]?.tokenHash ?? null;
}

/** One of the creator's own LIVE links, or null — a deactivated one has nothing left to do. */
export async function findOwnLiveLink(
  ctx: DataContext,
  creatorId: number,
  linkId: number,
): Promise<{ id: number; tokenKeyId: string } | null> {
  const rows = await ctx.tx
    .select({
      id: personalInviteLinks.id,
      tokenKeyId: sql<string>`split_part(${personalInviteLinks.tokenHash}, '.', 1)`,
    })
    .from(personalInviteLinks)
    .where(
      and(
        eq(personalInviteLinks.id, linkId),
        eq(personalInviteLinks.createdById, creatorId),
        isNull(personalInviteLinks.revokedAt),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

/** What `PATCH /me/invite-links/{id}` may change; a field left out stays as it is. */
export interface LinkChanges {
  label?: string | null;
  message?: string | null;
  groupIds?: number[];
  notifySignups?: boolean;
}

/**
 * Change one of the creator's LIVE links. Null when it is not their live link
 * (the route's 404). Like `revokeLink`, it names the creator itself rather
 * than trusting the policy alone.
 */
export async function updateLink(
  ctx: DataContext,
  creatorId: number,
  linkId: number,
  changes: LinkChanges,
): Promise<{ id: number } | null> {
  const rows = await ctx.tx
    .update(personalInviteLinks)
    .set(changes)
    .where(
      and(
        eq(personalInviteLinks.id, linkId),
        eq(personalInviteLinks.createdById, creatorId),
        isNull(personalInviteLinks.revokedAt),
      ),
    )
    .returning({ id: personalInviteLinks.id });
  return rows[0] ?? null;
}

/** Deactivate. False when there was no live link of theirs to deactivate. */
export async function revokeLink(ctx: DataContext, creatorId: number, linkId: number): Promise<boolean> {
  const rows = await ctx.tx
    .update(personalInviteLinks)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(personalInviteLinks.id, linkId),
        eq(personalInviteLinks.createdById, creatorId),
        isNull(personalInviteLinks.revokedAt),
      ),
    )
    .returning({ id: personalInviteLinks.id });
  return rows.length > 0;
}

/**
 * The message of the live link a token names, for its holder — through the
 * definer function (drizzle/0176), which applies every rule that makes a link
 * dead. Null for none.
 */
export async function messageByTokenHash(ctx: DataContext, hash: string): Promise<string | null> {
  const rows = (await ctx.tx.execute(sql`
    SELECT app_personal_invite_link_message_by_token_hash(${hash}) AS message
  `)) as unknown as Array<{ message: string | null }>;
  return rows[0]?.message ?? null;
}

/**
 * The live link a token names, and its creator — through the SECURITY DEFINER
 * capability, which is where deactivation and the kill switch are applied.
 */
export async function findLiveLinkByTokenHash(
  ctx: DataContext,
  hash: string,
): Promise<{ linkId: number; creatorId: number } | null> {
  const rows = (await ctx.tx.execute(sql`
    SELECT link_id, creator_id FROM app_personal_invite_link_by_token_hash(${hash})
  `)) as unknown as Array<{ link_id: string | number; creator_id: string | number }>;
  const row = rows[0];
  return row ? { linkId: Number(row.link_id), creatorId: Number(row.creator_id) } : null;
}

export interface RecommendedGroupRow {
  id: number;
  name: string;
  privacyLevel: (typeof groups.$inferSelect)["privacyLevel"];
  coverImageId: number | null;
}

/**
 * The groups a link recommends, in the creator's order: the definer function
 * decides WHICH (live, and the creator is still in them), the ordinary
 * `groups_select` policy serves their public fields.
 */
export async function recommendedGroups(ctx: DataContext, linkId: number): Promise<RecommendedGroupRow[]> {
  const ids = ((await ctx.tx.execute(sql`
    SELECT group_id FROM app_personal_invite_link_groups(${linkId})
  `)) as unknown as Array<{ group_id: string | number }>).map((r) => Number(r.group_id));
  if (ids.length === 0) return [];
  const rows = await ctx.tx
    .select({
      id: groups.id,
      name: groups.name,
      privacyLevel: groups.privacyLevel,
      coverImageId: groups.coverImageId,
    })
    .from(groups)
    .where(
      and(
        inArray(groups.id, ids),
        // OSO-1452 (D9): never a members-only sub-group, though one may have
        // been switched to members-only after the link recommended it — the
        // newcomer could never join it. The narrowed `groups_select` policy
        // (drizzle/0136) is the backstop for every other reader.
        sql`(${groups.parentId} IS NULL OR ${groups.audience} = 'open')`,
      ),
    );
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.flatMap((id) => byId.get(id) ?? []);
}

/** Of `groupIds`, the members-only sub-groups (D1): a personal link may not recommend them. */
export async function membersOnlyGroupIds(ctx: DataContext, groupIds: number[]): Promise<number[]> {
  if (groupIds.length === 0) return [];
  const rows = await ctx.tx
    .select({ id: groups.id })
    .from(groups)
    .where(
      and(inArray(groups.id, groupIds), sql`${groups.parentId} IS NOT NULL`, eq(groups.audience, "members_only")),
    );
  return rows.map((r) => r.id);
}

/** Of `groupIds`, the ones `userId` is an active member of. */
export async function activeGroupIdsOf(
  ctx: DataContext,
  userId: number,
  groupIds: number[],
): Promise<number[]> {
  if (groupIds.length === 0) return [];
  const rows = await ctx.tx
    .select({ groupId: memberships.groupId })
    .from(memberships)
    .innerJoin(groups, and(eq(groups.id, memberships.groupId), isNull(groups.deletedAt)))
    .where(
      and(
        eq(memberships.userId, userId),
        eq(memberships.status, "active"),
        inArray(memberships.groupId, groupIds),
      ),
    );
  return rows.map((r) => r.groupId);
}

/**
 * Who brought this account in and through which link (both null for most
 * accounts), whether it may invite, and whether it is still owed the welcome
 * screen (OSO-974): never shown one, AND in no group right now. The second
 * half is the spec's "a new account whose first sign-in finds it in zero
 * groups" — somebody who came in through a group's link or an emailed
 * invitation is in that group and is never welcomed. It is asked of the
 * viewer's own memberships, which `memberships_select` shows them.
 */
export async function invitationOf(
  ctx: DataContext,
  userId: number,
): Promise<{
  invitedById: number | null;
  inviteLinkId: number | null;
  canInvite: boolean;
  welcomePending: boolean;
} | null> {
  const rows = await ctx.tx
    .select({
      invitedById: users.invitedById,
      inviteLinkId: users.inviteLinkId,
      canInvite: users.canInvite,
      // `users.id` spelled out: `${users.id}` renders a bare "id", which
      // inside the subquery binds to `memberships.id` (see `listMyLinks`).
      // A CASE, not an AND: this runs on every `/me` poll, and CASE is what
      // guarantees the membership probe is skipped for the welcomed — every
      // account but a newcomer's — where AND leaves the order to the planner.
      welcomePending: sql<boolean>`CASE WHEN users.welcomed_at IS NOT NULL THEN false
        ELSE NOT EXISTS (
          SELECT 1 FROM memberships m
           WHERE m.user_id = users.id AND m.status = 'active') END`,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * The switch of the personal link the CALLER came in through (OSO-1271), or
 * null when they came in by none. Not a join in `invitationOf`: the link row is
 * the creator's alone under RLS and the newcomer reads this, so it goes through
 * a definer function (drizzle/0127) that answers for the caller's own id only.
 * Asked once, at activation, not on every `/me` poll.
 */
export async function ownInviteLinkNotifies(ctx: DataContext, userId: number): Promise<boolean | null> {
  const rows = (await ctx.tx.execute(sql`
    SELECT app_own_invite_link_notifies(${userId}) AS notifies
  `)) as unknown as Array<{ notifies: boolean | null }>;
  return rows[0]?.notifies ?? null;
}

/**
 * OSO-2339 (D5): whether the personal link the CALLER came in through is still
 * live. A link revoked between signup and activation makes no contact. Through
 * a definer function for the same reason as `ownInviteLinkNotifies`
 * (drizzle/0213); null when they came in by none.
 */
export async function ownInviteLinkLive(ctx: DataContext, userId: number): Promise<boolean | null> {
  const rows = (await ctx.tx.execute(sql`
    SELECT app_own_invite_link_live(${userId}) AS live
  `)) as unknown as Array<{ live: boolean | null }>;
  return rows[0]?.live ?? null;
}

/** The welcome screen was shown (OSO-974). Idempotent: the first stamp stands. */
export async function markWelcomed(ctx: DataContext, userId: number): Promise<void> {
  await ctx.tx
    .update(users)
    .set({ welcomedAt: new Date() })
    .where(and(eq(users.id, userId), isNull(users.welcomedAt)));
}

/** "Har inviteret N": ACTIVATED accounts this person brought in. */
export async function invitedCount(ctx: DataContext, userId: number): Promise<number> {
  const rows = await ctx.tx
    .select({ n: count() })
    .from(users)
    .where(and(eq(users.invitedById, userId), eq(users.active, true)));
  return Number(rows[0]?.n ?? 0);
}

/**
 * The kill switch (/admin). Off REVOKES every live link of theirs (spec §3.6),
 * through a staff-only definer function: the admin cannot see the rows under
 * the creator-only policy. Turning it on again revives nothing.
 */
export async function setCanInvite(ctx: DataContext, userId: number, canInvite: boolean): Promise<void> {
  await ctx.tx.update(users).set({ canInvite }).where(eq(users.id, userId));
  if (!canInvite) await ctx.tx.execute(sql`SELECT app_revoke_personal_invite_links(${userId})`);
}
