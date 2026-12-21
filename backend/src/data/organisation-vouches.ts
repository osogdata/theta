import { and, desc, eq, gt, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { dmRefusedSql, vouchedOnlySql } from "../db/verified.ts";
import { forgetSessionsOf } from "../auth/session-cache.ts";
import { organisations, organisationVouchers, organisationVouches, users } from "../db/schema/index.ts";
import type { DataContext } from "./context.ts";

/**
 * ============================================================================
 * ORGANISATION VOUCHES, phase 1 (drizzle/0217, OSO-2344)
 * ============================================================================
 *
 * "Kan verificere" (`organisation_vouchers`) and the vouches its holders make
 * (`organisation_vouches`). Neither table has RLS (see the schema), so this
 * module is their only reader and writer, and every caller has checked who is
 * asking first: staff for the role, a live role holder (or staff) for an
 * organisation's vouches, the token for an invitation.
 *
 * WHAT THE SESSION CACHE HOLDS. A live accepted vouch makes the account's
 * verification `'organisation'` (src/db/verified.ts), so accepting or removing
 * one, and closing or reopening its organisation, forgets the person's cached
 * sessions. The organisation losing its OWN verification (its owner's MitID,
 * a suspension, its two-step) is not seen by them until the cache's TTL runs
 * out (5 s by default), as drizzle/0216 says of the organisation itself. What
 * the vouch then allows (the groups the organisation runs) is read from the
 * database on every write, never cached.
 */

/* --- the scope: what a vouched-only account may write ----------------------- */

/** The thing a write goes to, as `app_vouched_may_write` names it. */
export type ScopeSubject =
  | "group"
  | "post"
  | "event"
  /** An event's organisers' write: every one of its groups in scope (drizzle/0217). */
  | "event_organiser"
  | "conversation"
  | "message"
  | "call"
  | "document"
  | "flag"
  | "invite"
  | "invite_link"
  | "messenger_import";

/** Is the vouch this account's only verification (`verificationMethodOf` = `'organisation'`)? */
export async function isVouchedOnly(ctx: DataContext, userId: number): Promise<boolean> {
  const rows = await ctx.tx.execute<{ v: boolean }>(sql`SELECT app_vouched_only(${userId}::bigint) AS v`);
  return [...rows][0]?.v === true;
}

/** May the VIEWER write to this thing: it belongs to a group a vouching organisation runs. */
export async function viewerMayWrite(ctx: DataContext, kind: ScopeSubject, id: number): Promise<boolean> {
  const rows = await ctx.tx.execute<{ v: boolean }>(
    sql`SELECT app_vouched_may_write(${kind}::text, ${id}::bigint) AS v`,
  );
  return [...rows][0]?.v === true;
}

/** A group run by an organisation that vouches for `userId`. */
export async function scopeHas(ctx: DataContext, userId: number, groupId: number): Promise<boolean> {
  const rows = await ctx.tx.execute<{ v: boolean }>(
    sql`SELECT app_vouched_scope_has(${userId}::bigint, ${groupId}::bigint) AS v`,
  );
  return [...rows][0]?.v === true;
}

/**
 * A direct (non-group) conversation that `userId` may not write in
 * (drizzle/0217), however it began: a vouch made after it does not open it.
 *
 *  - The sender is the vouched-only one, and a LIVE seat (not left or
 *    declined) shares no group in their scope.
 *  - Or it is a one-to-one, and the other (live) seat is the vouched-only one,
 *    apart from the sender.
 *
 * A vouched person's state never closes a conversation between two others:
 * in a named chat it is only the vouched person who cannot write. Staff and
 * bots are no one's "apart" (`app_vouched_dm_exempt`).
 */
export async function dmApart(ctx: DataContext, conversationId: number, userId: number): Promise<boolean> {
  const uid = sql`${userId}::bigint`;
  const cid = sql`${conversationId}::bigint`;
  const rows = await ctx.tx.execute<{ v: boolean }>(sql`
    WITH others AS (
      SELECT cp.user_id, cp.state IN ('pending', 'accepted') AS live
        FROM conversations c
        JOIN conversation_participants cp
          ON cp.conversation_id = c.id AND cp.user_id IS NOT NULL AND cp.user_id <> ${uid}
       WHERE c.id = ${cid} AND c.group_id IS NULL
    )
    SELECT CASE
             WHEN ${vouchedOnlySql(uid)}
               THEN EXISTS (SELECT 1 FROM others o
                             WHERE o.live AND NOT app_vouched_shares_scope(${uid}, o.user_id)
                               AND NOT app_vouched_dm_exempt(o.user_id))
             ELSE (SELECT count(*) FROM others) = 1
                  AND EXISTS (SELECT 1 FROM others o WHERE o.live AND ${dmRefusedSql(uid, sql`o.user_id`)})
           END AS v`);
  return [...rows][0]?.v === true;
}

/* --- "Kan verificere" ------------------------------------------------------- */

export interface VoucherRow {
  userId: number;
  grantedById: number | null;
  grantedAt: Date;
  /** Null while the role is only offered. */
  acceptedAt: Date | null;
}

/** The organisation's open rows, offered and live, oldest first. */
export async function listVouchers(ctx: DataContext, organisationId: number): Promise<VoucherRow[]> {
  return ctx.tx
    .select({
      userId: organisationVouchers.userId,
      grantedById: organisationVouchers.grantedById,
      grantedAt: organisationVouchers.grantedAt,
      acceptedAt: organisationVouchers.acceptedAt,
    })
    .from(organisationVouchers)
    .innerJoin(users, eq(users.id, organisationVouchers.userId))
    .where(
      and(
        eq(organisationVouchers.organisationId, organisationId),
        isNull(organisationVouchers.revokedAt),
        isNull(users.deletedAt),
      ),
    )
    .orderBy(organisationVouchers.grantedAt);
}

/**
 * VOUCHING IS SWITCHED ON for these organisations: someone holds "Kan
 * verificere" or has been offered it. Only staff give the first role, so an
 * organisation nobody at Theta has picked has none, and its owner is not shown
 * the vouching page at all (the feature is not announced yet).
 */
export async function withVouchers(ctx: DataContext, organisationIds: readonly number[]): Promise<Set<number>> {
  if (organisationIds.length === 0) return new Set();
  const rows = await ctx.tx
    .selectDistinct({ organisationId: organisationVouchers.organisationId })
    .from(organisationVouchers)
    .innerJoin(users, eq(users.id, organisationVouchers.userId))
    .where(
      and(
        inArray(organisationVouchers.organisationId, [...organisationIds]),
        isNull(organisationVouchers.revokedAt),
        isNull(users.deletedAt),
      ),
    );
  return new Set(rows.map((r) => r.organisationId));
}

/** Offer the role. Idempotent: an open offer or a live role stays as it is. */
export async function offerVoucher(
  ctx: DataContext,
  input: { organisationId: number; userId: number; grantedById: number },
): Promise<void> {
  await ctx.tx.insert(organisationVouchers).values(input).onConflictDoNothing();
}

/** The offered person takes the role. False when there is no open offer. */
export async function acceptVoucher(ctx: DataContext, organisationId: number, userId: number): Promise<boolean> {
  const rows = await ctx.tx
    .update(organisationVouchers)
    .set({ acceptedAt: new Date() })
    .where(
      and(
        eq(organisationVouchers.organisationId, organisationId),
        eq(organisationVouchers.userId, userId),
        isNull(organisationVouchers.acceptedAt),
        isNull(organisationVouchers.revokedAt),
      ),
    )
    .returning({ id: organisationVouchers.id });
  return rows.length > 0;
}

/** Take the role or the offer back (or step down). False when there was none. The vouches stay. */
export async function revokeVoucher(
  ctx: DataContext,
  organisationId: number,
  userId: number,
  revokedById: number,
): Promise<boolean> {
  const rows = await ctx.tx
    .update(organisationVouchers)
    .set({ revokedAt: new Date(), revokedById })
    .where(
      and(
        eq(organisationVouchers.organisationId, organisationId),
        eq(organisationVouchers.userId, userId),
        isNull(organisationVouchers.revokedAt),
      ),
    )
    .returning({ id: organisationVouchers.id });
  return rows.length > 0;
}

/**
 * The open organisations `userId` holds "Kan verificere" for (`Me.vouching`),
 * or, with `offered`, those that offered it and wait for an answer
 * (`Me.vouchingOffers`).
 */
export async function vouchingFor(
  ctx: DataContext,
  userId: number,
  opts: { offered?: boolean } = {},
): Promise<{ organisationId: number; name: string }[]> {
  const rows = await ctx.tx
    .select({ organisationId: organisations.id, name: users.name, officialName: organisations.officialName })
    .from(organisationVouchers)
    .innerJoin(organisations, eq(organisations.id, organisationVouchers.organisationId))
    .innerJoin(users, eq(users.id, organisations.userId))
    .where(
      and(
        eq(organisationVouchers.userId, userId),
        opts.offered ? isNull(organisationVouchers.acceptedAt) : isNotNull(organisationVouchers.acceptedAt),
        isNull(organisationVouchers.revokedAt),
        isNull(organisations.closedAt),
        isNull(users.deletedAt),
      ),
    )
    .orderBy(organisations.officialName);
  return rows.map((r) => ({ organisationId: r.organisationId, name: r.name ?? r.officialName }));
}

/** Does `userId` hold the live role for this (open) organisation? */
export async function isVoucher(ctx: DataContext, organisationId: number, userId: number): Promise<boolean> {
  return (await vouchingFor(ctx, userId)).some((o) => o.organisationId === organisationId);
}

/** The groups the organisation runs: to a live role holder of it, or staff (`app_organisation_run_groups`). */
export async function runGroups(ctx: DataContext, organisationId: number): Promise<{ id: number; name: string }[]> {
  const rows = await ctx.tx.execute<{ group_id: string | number; name: string }>(
    sql`SELECT group_id, name FROM app_organisation_run_groups(${organisationId}::bigint)`,
  );
  return [...rows].map((r) => ({ id: Number(r.group_id), name: r.name }));
}

/* --- the vouches ------------------------------------------------------------ */

export interface VouchRow {
  id: number;
  organisationId: number;
  userId: number | null;
  email: string;
  vouchedName: string;
  adultConfirmedAt: Date;
  vouchedById: number | null;
  groupIds: number[];
  expiresAt: Date;
  sentAt: Date;
  acceptedAt: Date | null;
  revokedAt: Date | null;
  revokedById: number | null;
  createdAt: Date;
}

const vouchColumns = {
  id: organisationVouches.id,
  organisationId: organisationVouches.organisationId,
  userId: organisationVouches.userId,
  email: organisationVouches.email,
  vouchedName: organisationVouches.vouchedName,
  adultConfirmedAt: organisationVouches.adultConfirmedAt,
  vouchedById: organisationVouches.vouchedById,
  groupIds: organisationVouches.groupIds,
  expiresAt: organisationVouches.expiresAt,
  sentAt: organisationVouches.sentAt,
  acceptedAt: organisationVouches.acceptedAt,
  revokedAt: organisationVouches.revokedAt,
  revokedById: organisationVouches.revokedById,
  createdAt: organisationVouches.createdAt,
};

export async function insertVouch(
  ctx: DataContext,
  input: {
    organisationId: number;
    email: string;
    vouchedName: string;
    vouchedById: number;
    groupIds: number[];
    tokenHash: string;
    expiresAt: Date;
  },
): Promise<VouchRow> {
  const now = new Date();
  const rows = await ctx.tx
    .insert(organisationVouches)
    .values({ ...input, adultConfirmedAt: now, sentAt: now })
    .returning(vouchColumns);
  return rows[0]!;
}

/**
 * One role holder's invitations one at a time, until the transaction ends:
 * the daily cap is a count and then an insert, and two at once would both
 * count 49.
 */
export async function lockVoucherCap(ctx: DataContext, vouchedById: number): Promise<void> {
  await ctx.tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('organisation_vouch_cap:' || ${vouchedById}::text, 0))`);
}

/** How many vouches `vouchedById` made since `since`: the daily cap. */
export async function countVouchesSince(ctx: DataContext, vouchedById: number, since: Date): Promise<number> {
  const rows = await ctx.tx
    .select({ n: sql<number>`count(*)::int` })
    .from(organisationVouches)
    .where(and(eq(organisationVouches.vouchedById, vouchedById), gt(organisationVouches.createdAt, since)));
  return rows[0]?.n ?? 0;
}

/** An organisation's vouches, newest first: the role holder's list and the audit. */
export async function listVouches(ctx: DataContext, organisationId: number, limit: number): Promise<VouchRow[]> {
  return ctx.tx
    .select(vouchColumns)
    .from(organisationVouches)
    .where(eq(organisationVouches.organisationId, organisationId))
    .orderBy(desc(organisationVouches.createdAt))
    .limit(limit);
}

export async function findVouch(ctx: DataContext, organisationId: number, vouchId: number): Promise<VouchRow | null> {
  const rows = await ctx.tx
    .select(vouchColumns)
    .from(organisationVouches)
    .where(and(eq(organisationVouches.id, vouchId), eq(organisationVouches.organisationId, organisationId)))
    .limit(1);
  return rows[0] ?? null;
}

export interface VouchByToken extends VouchRow {
  organisationName: string;
  organisationClosed: boolean;
  groups: { id: number; name: string }[];
}

/** The invitation behind a token's hash, open or not: the route says which states it answers. */
export async function findVouchByTokenHash(ctx: DataContext, tokenHash: string): Promise<VouchByToken | null> {
  const rows = await ctx.tx
    .select({
      ...vouchColumns,
      organisationName: sql<string>`coalesce(${users.name}, ${organisations.officialName})`,
      organisationClosed: sql<boolean>`${organisations.closedAt} IS NOT NULL`,
    })
    .from(organisationVouches)
    .innerJoin(organisations, eq(organisations.id, organisationVouches.organisationId))
    .innerJoin(users, eq(users.id, organisations.userId))
    .where(eq(organisationVouches.tokenHash, tokenHash))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  const groups = await ctx.tx.execute<{ group_id: string | number; name: string }>(
    sql`SELECT group_id, name FROM app_organisation_vouch_groups(${tokenHash})`,
  );
  return { ...row, groups: [...groups].map((g) => ({ id: Number(g.group_id), name: g.name })) };
}

/** Send it again: a new token and thirty days more. Only while nobody has taken it up or removed it. */
export async function renewVouch(
  ctx: DataContext,
  vouchId: number,
  input: { tokenHash: string; expiresAt: Date },
): Promise<boolean> {
  const rows = await ctx.tx
    .update(organisationVouches)
    .set({ tokenHash: input.tokenHash, expiresAt: input.expiresAt, sentAt: new Date() })
    .where(
      and(
        eq(organisationVouches.id, vouchId),
        isNull(organisationVouches.acceptedAt),
        isNull(organisationVouches.revokedAt),
      ),
    )
    .returning({ id: organisationVouches.id });
  return rows.length > 0;
}

/**
 * The person takes the vouch up: it becomes theirs. A live vouch the same
 * organisation already made for them is replaced (removed, by nobody), so
 * there is one per organisation and person. False when the invitation is
 * spent, removed or expired, or the organisation is closed.
 */
export async function acceptVouch(ctx: DataContext, vouchId: number, userId: number): Promise<boolean> {
  const [row] = await ctx.tx
    .select({ organisationId: organisationVouches.organisationId })
    .from(organisationVouches)
    .innerJoin(organisations, eq(organisations.id, organisationVouches.organisationId))
    .where(
      and(
        eq(organisationVouches.id, vouchId),
        isNull(organisationVouches.acceptedAt),
        isNull(organisationVouches.revokedAt),
        gt(organisationVouches.expiresAt, new Date()),
        isNull(organisations.closedAt),
      ),
    )
    .for("update", { of: organisationVouches })
    .limit(1);
  if (!row) return false;
  await ctx.tx
    .update(organisationVouches)
    .set({ revokedAt: new Date(), revokedById: null })
    .where(
      and(
        eq(organisationVouches.organisationId, row.organisationId),
        eq(organisationVouches.userId, userId),
        isNotNull(organisationVouches.acceptedAt),
        isNull(organisationVouches.revokedAt),
      ),
    );
  await ctx.tx
    .update(organisationVouches)
    .set({ userId, acceptedAt: new Date() })
    .where(eq(organisationVouches.id, vouchId));
  forgetSessionsOf(ctx.tx, userId);
  return true;
}

/**
 * Remove a vouch: an invitation no longer works, an accepted one stops
 * counting. Null when already removed; else the person it was accepted by AS
 * THE UPDATE FOUND IT (null for an invitation nobody took up). The caller
 * acts on that, not on a row it read before: an acceptance that commits in
 * between is what the update sees, after waiting for its lock.
 */
export async function revokeVouch(
  ctx: DataContext,
  vouchId: number,
  revokedById: number,
): Promise<{ userId: number | null } | null> {
  const rows = await ctx.tx
    .update(organisationVouches)
    .set({ revokedAt: new Date(), revokedById })
    .where(and(eq(organisationVouches.id, vouchId), isNull(organisationVouches.revokedAt)))
    .returning({ userId: organisationVouches.userId });
  for (const r of rows) if (r.userId != null) forgetSessionsOf(ctx.tx, r.userId);
  return rows[0] ? { userId: rows[0].userId } : null;
}

/**
 * A removed vouch's person leaves the groups the organisation runs, unless
 * they still count there (`app_organisation_vouch_leave`, which checks the
 * caller is a role holder of the organisation or staff). How many rows went.
 */
export async function leaveOrganisationGroups(ctx: DataContext, vouchId: number): Promise<number> {
  const rows = await ctx.tx.execute<{ n: number }>(sql`SELECT app_organisation_vouch_leave(${vouchId}::bigint) AS n`);
  return Number([...rows][0]?.n ?? 0);
}

/** "Verificeret af": the open organisations with a live vouch for each person; `id` is the organisation's account. */
export async function vouchedByForUsers(
  ctx: DataContext,
  userIds: readonly number[],
): Promise<Map<number, { id: number; name: string }[]>> {
  const out = new Map<number, { id: number; name: string }[]>();
  if (userIds.length === 0) return out;
  const rows = await ctx.tx
    .select({
      userId: organisationVouches.userId,
      id: organisations.userId,
      name: sql<string>`coalesce(${users.name}, ${organisations.officialName})`,
    })
    .from(organisationVouches)
    .innerJoin(organisations, eq(organisations.id, organisationVouches.organisationId))
    .innerJoin(users, eq(users.id, organisations.userId))
    .where(
      and(
        inArray(organisationVouches.userId, [...new Set(userIds)]),
        isNotNull(organisationVouches.acceptedAt),
        isNull(organisationVouches.revokedAt),
        isNull(organisations.closedAt),
        isNull(users.deletedAt),
        // As `app_organisation_vouched`: only an organisation that may write itself vouches.
        sql`app_organisation_verified(${organisations.userId})`,
      ),
    )
    .orderBy(organisations.officialName);
  for (const r of rows) {
    if (r.userId == null) continue;
    const list = out.get(r.userId) ?? [];
    list.push({ id: r.id, name: r.name });
    out.set(r.userId, list);
  }
  return out;
}

/** Forget the cached sessions of everybody this organisation vouches for: its closing changes their verification. */
export async function forgetVouchedSessions(ctx: DataContext, organisationId: number): Promise<void> {
  const rows = await ctx.tx
    .select({ userId: organisationVouches.userId })
    .from(organisationVouches)
    .where(
      and(
        eq(organisationVouches.organisationId, organisationId),
        isNotNull(organisationVouches.userId),
        isNull(organisationVouches.revokedAt),
      ),
    );
  for (const r of rows) if (r.userId != null) forgetSessionsOf(ctx.tx, r.userId);
}
