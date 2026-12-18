import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { forgetSessionsOf } from "../auth/session-cache.ts";
import { groups, memberships, organisationErhvervRequests, organisationGroupInvites, organisations, users } from "../db/schema/index.ts";
import { verificationMethodOf } from "../db/verified.ts";
import { isUniqueViolation } from "../lib/pg-errors.ts";
import type { DataContext } from "./context.ts";

/**
 * ============================================================================
 * ORGANISATIONSKONTI v1 (drizzle/0216): an organisation's own account
 * ============================================================================
 *
 * `organisations` and `organisation_group_invites` have no RLS (see the
 * schema), so this module is their only reader and writer, and every caller
 * has checked who may ask before it gets here: the owner for their own
 * organisations, the organisation's own session for its invitations, a
 * group's admin for the group's, staff for the rest.
 *
 * WHAT THE SESSION CACHE HOLDS. `app_organisation_verified` reads the
 * owner, the row's `closed_at` and the account's factors, so every write here
 * that can change it forgets the organisation's cached sessions. A change on
 * the OWNER's side (losing MitID, a suspension) is not seen until the cache's
 * TTL runs out, as a bot rename is not.
 */

export type OrganisationMethod = "mitid_erhverv" | "theta";
export type ErhvervRole = "employee" | "signatory";

export interface OrganisationRow {
  id: number;
  userId: number;
  /** The account's display name (`users.name`). */
  name: string | null;
  email: string;
  active: boolean;
  officialName: string;
  cvr: string | null;
  method: OrganisationMethod;
  erhvervRole: ErhvervRole | null;
  ownerId: number | null;
  ownerName: string | null;
  /** The owner is a verified person, not deleted or suspended: somebody stands behind it. */
  ownerActive: boolean;
  pendingOwnerId: number | null;
  verifiedAt: Date;
  sharedCvrAllowed: boolean;
  cvrFlaggedAt: Date | null;
  closedAt: Date | null;
  createdAt: Date;
  /** `app_organisation_verified`: may write. */
  verified: boolean;
  /** The account has a passkey or an authenticator app. */
  hasTwoStep: boolean;
}

function columns() {
  return {
    id: organisations.id,
    userId: organisations.userId,
    name: users.name,
    email: users.email,
    active: users.active,
    officialName: organisations.officialName,
    cvr: organisations.cvr,
    method: sql<OrganisationMethod>`${organisations.method}`,
    erhvervRole: sql<ErhvervRole | null>`${organisations.erhvervRole}`,
    ownerId: organisations.ownerId,
    ownerName: sql<string | null>`(SELECT o.name FROM users o WHERE o.id = ${organisations.ownerId})`,
    ownerActive: sql<boolean>`COALESCE((
      SELECT o.deleted_at IS NULL AND (o.suspended_till IS NULL OR o.suspended_till < now())
        FROM users o WHERE o.id = ${organisations.ownerId}
    ) AND ${verificationMethodOf(sql`${organisations.ownerId}`)} IN ('mitid', 'theta'), false)`,
    pendingOwnerId: organisations.pendingOwnerId,
    verifiedAt: organisations.verifiedAt,
    sharedCvrAllowed: organisations.sharedCvrAllowed,
    cvrFlaggedAt: organisations.cvrFlaggedAt,
    closedAt: organisations.closedAt,
    createdAt: organisations.createdAt,
    verified: sql<boolean>`app_organisation_verified(${organisations.userId})`,
    hasTwoStep: sql<boolean>`app_has_two_step(${organisations.userId})`,
  };
}

function base(ctx: DataContext) {
  return ctx.tx
    .select(columns())
    .from(organisations)
    .innerJoin(users, eq(users.id, organisations.userId))
    .where(isNull(users.deletedAt))
    .$dynamic();
}

export async function findById(ctx: DataContext, id: number): Promise<OrganisationRow | null> {
  const rows = await base(ctx).where(and(isNull(users.deletedAt), eq(organisations.id, id))).limit(1);
  return rows[0] ?? null;
}

export async function findByUserId(ctx: DataContext, userId: number): Promise<OrganisationRow | null> {
  const rows = await base(ctx).where(and(isNull(users.deletedAt), eq(organisations.userId, userId))).limit(1);
  return rows[0] ?? null;
}

/** Is this account an organisation's? One column, for the routes' refusals. */
export async function isOrganisationAccount(ctx: DataContext, userId: number): Promise<boolean> {
  const rows = await ctx.tx
    .select({ is: users.isOrganisation })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return rows[0]?.is === true;
}

/** The open organisations on a CVR number, oldest first. */
export async function findLiveByCvr(ctx: DataContext, cvr: string): Promise<OrganisationRow[]> {
  return base(ctx)
    .where(and(isNull(users.deletedAt), eq(organisations.cvr, cvr), isNull(organisations.closedAt)))
    .orderBy(organisations.createdAt);
}

/** What a person owns, or has been offered to own, newest first. */
export async function listForOwner(ctx: DataContext, personId: number): Promise<OrganisationRow[]> {
  return base(ctx)
    .where(
      and(
        isNull(users.deletedAt),
        isNull(organisations.closedAt),
        or(eq(organisations.ownerId, personId), eq(organisations.pendingOwnerId, personId)),
      ),
    )
    .orderBy(desc(organisations.createdAt));
}

/** Staff's list: every organisation, newest first, closed ones included. */
export async function listAll(ctx: DataContext, limit: number): Promise<OrganisationRow[]> {
  return base(ctx).orderBy(desc(organisations.createdAt)).limit(limit);
}

export interface NewOrganisation {
  /** The account's display name, chosen by the owner. */
  name: string;
  email: string;
  officialName: string;
  cvr: string | null;
  method: OrganisationMethod;
  erhvervRole: ErhvervRole | null;
  erhvervSubjectHash: string | null;
  ownerId: number;
  verifiedById: number;
  sharedCvrAllowed?: boolean;
}

export class CvrTakenError extends Error {
  constructor() {
    super("an open organisation already holds this CVR number");
  }
}


/**
 * The account and its row, in the caller's transaction. The account is made
 * INACTIVE and with NO PASSWORD: whoever opens the activation mail at the
 * organisation's address chooses it (`POST /registrations/activate`), so an
 * owner cannot hang an organisation on an address they do not hold.
 */
export async function insertOrganisation(
  ctx: DataContext,
  input: NewOrganisation,
): Promise<{ id: number; userId: number }> {
  const user = await ctx.tx
    .insert(users)
    .values({
      firstName: input.name,
      lastName: null,
      email: input.email,
      passwordAlgorithm: null,
      passwordHash: null,
      active: false,
      isOrganisation: true,
    })
    .returning({ id: users.id });
  const userId = user[0]!.id;
  try {
    const rows = await ctx.tx
      .insert(organisations)
      .values({
        userId,
        officialName: input.officialName,
        cvr: input.cvr,
        method: input.method,
        erhvervRole: input.erhvervRole,
        erhvervSubjectHash: input.erhvervSubjectHash,
        ownerId: input.ownerId,
        verifiedById: input.verifiedById,
        sharedCvrAllowed: input.sharedCvrAllowed ?? false,
      })
      .returning({ id: organisations.id });
    return { id: rows[0]!.id, userId };
  } catch (error) {
    if (isUniqueViolation(error, "organisations_live_cvr_key")) throw new CvrTakenError();
    throw error;
  }
}

/**
 * A NEW OWNER, at once: a signatory's MitID Erhverv login for the CVR
 * (the recovery path), or staff. A pending handover is dropped with it.
 * `proof` refreshes how the organisation is vouched for when it changed.
 */
export async function setOwner(
  ctx: DataContext,
  id: number,
  ownerId: number,
  proof?: { erhvervRole: ErhvervRole; erhvervSubjectHash: string; officialName: string },
): Promise<void> {
  const rows = await ctx.tx
    .update(organisations)
    .set({
      ownerId,
      pendingOwnerId: null,
      ...(proof
        ? {
            // A staff-made organisation with a CVR becomes an Erhverv one: the check constraint wants both.
            method: "mitid_erhverv" as const,
            erhvervRole: proof.erhvervRole,
            erhvervSubjectHash: proof.erhvervSubjectHash,
            officialName: proof.officialName,
            verifiedById: ownerId,
            verifiedAt: new Date(),
          }
        : {}),
    })
    .where(eq(organisations.id, id))
    .returning({ userId: organisations.userId });
  for (const r of rows) forgetSessionsOf(ctx.tx, r.userId);
}

/**
 * The owner offers the organisation to somebody; null clears the offer. Only
 * while `ownerId` still owns it: a takeover that lands between the caller's
 * check and this write leaves the new owner's organisation alone. False then.
 */
export async function setPendingOwner(
  ctx: DataContext,
  id: number,
  personId: number | null,
  /** The owner making or withdrawing the offer; undefined when the offered person declines. */
  ownerId?: number,
): Promise<boolean> {
  const rows = await ctx.tx
    .update(organisations)
    .set({ pendingOwnerId: personId })
    .where(and(eq(organisations.id, id), ownerId === undefined ? undefined : eq(organisations.ownerId, ownerId)))
    .returning({ id: organisations.id });
  return rows.length > 0;
}

/** The offered person accepts: false when the offer is no longer theirs. */
export async function acceptOwnership(ctx: DataContext, id: number, personId: number): Promise<boolean> {
  const rows = await ctx.tx
    .update(organisations)
    .set({ ownerId: personId, pendingOwnerId: null })
    .where(and(eq(organisations.id, id), eq(organisations.pendingOwnerId, personId), isNull(organisations.closedAt)))
    .returning({ userId: organisations.userId });
  for (const r of rows) forgetSessionsOf(ctx.tx, r.userId);
  return rows.length > 0;
}

/** Staff: allow a second organisation on the same CVR, or close one. */
export async function updateByStaff(
  ctx: DataContext,
  id: number,
  patch: { sharedCvrAllowed?: boolean; closed?: boolean },
): Promise<void> {
  const rows = await ctx.tx
    .update(organisations)
    .set({
      ...(patch.sharedCvrAllowed === undefined ? {} : { sharedCvrAllowed: patch.sharedCvrAllowed }),
      ...(patch.closed === undefined ? {} : { closedAt: patch.closed ? new Date() : null }),
    })
    .where(eq(organisations.id, id))
    .returning({ userId: organisations.userId });
  for (const r of rows) forgetSessionsOf(ctx.tx, r.userId);
}

/**
 * The OWNER takes the account's two-step away (`app_organisation_reset_two_step`
 * checks it is them). The caller signs the account out everywhere in the same
 * transaction. Answers how many factors went.
 */
export async function resetTwoStepAsOwner(ctx: DataContext, orgUserId: number): Promise<number> {
  const rows = await ctx.tx.execute<{ n: number }>(sql`SELECT app_organisation_reset_two_step(${orgUserId}) AS n`);
  forgetSessionsOf(ctx.tx, orgUserId);
  return Number([...rows][0]?.n ?? 0);
}

/* --- what other people see ------------------------------------------------ */

export interface OrganisationFacts {
  officialName: string;
  cvr: string | null;
  method: OrganisationMethod;
  verified: boolean;
}

/** The organisation behind each account that has one, for profiles and hover cards. */
export async function factsByUserIds(
  ctx: DataContext,
  userIds: readonly number[],
): Promise<Map<number, OrganisationFacts>> {
  if (userIds.length === 0) return new Map();
  const rows = await ctx.tx
    .select({
      userId: organisations.userId,
      officialName: organisations.officialName,
      cvr: organisations.cvr,
      method: sql<OrganisationMethod>`${organisations.method}`,
      verified: sql<boolean>`app_organisation_verified(${organisations.userId})`,
    })
    .from(organisations)
    .where(and(inArray(organisations.userId, [...userIds]), isNull(organisations.closedAt)));
  return new Map(rows.map(({ userId, ...facts }) => [userId, facts]));
}

/**
 * "DREVET AF": the organisations that are an active admin of each group. Only
 * verified ones, so a closed organisation or one whose owner is gone stops
 * lending its name.
 */
export async function runByForGroups(
  ctx: DataContext,
  groupIds: readonly number[],
): Promise<Map<number, { id: number; name: string }[]>> {
  const out = new Map<number, { id: number; name: string }[]>();
  if (groupIds.length === 0) return out;
  const rows = await ctx.tx
    .select({ groupId: memberships.groupId, id: users.id, name: users.name })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(
      and(
        inArray(memberships.groupId, [...groupIds]),
        eq(memberships.status, "active"),
        eq(memberships.role, "admin"),
        eq(users.isOrganisation, true),
        isNull(users.deletedAt),
        sql`app_organisation_verified(${users.id})`,
      ),
    )
    .orderBy(users.name);
  for (const r of rows) {
    const list = out.get(r.groupId) ?? [];
    list.push({ id: r.id, name: r.name ?? "" });
    out.set(r.groupId, list);
  }
  return out;
}

/* --- a group's admin asks an organisation in ------------------------------ */

export interface GroupInviteRow {
  id: number;
  groupId: number;
  groupName: string;
  organisationUserId: number;
  invitedById: number | null;
  createdAt: Date;
}

/** Idempotent: a second invitation to the same organisation is the first one. */
export async function insertGroupInvite(
  ctx: DataContext,
  input: { groupId: number; organisationUserId: number; invitedById: number },
): Promise<GroupInviteRow> {
  await ctx.tx.insert(organisationGroupInvites).values(input).onConflictDoNothing();
  const rows = await inviteSelect(ctx)
    .where(
      and(
        eq(organisationGroupInvites.groupId, input.groupId),
        eq(organisationGroupInvites.organisationUserId, input.organisationUserId),
      ),
    )
    .limit(1);
  return rows[0]!;
}

function inviteSelect(ctx: DataContext) {
  return ctx.tx
    .select({
      id: organisationGroupInvites.id,
      groupId: organisationGroupInvites.groupId,
      groupName: groups.name,
      organisationUserId: organisationGroupInvites.organisationUserId,
      invitedById: organisationGroupInvites.invitedById,
      createdAt: organisationGroupInvites.createdAt,
    })
    .from(organisationGroupInvites)
    .innerJoin(groups, eq(groups.id, organisationGroupInvites.groupId))
    .$dynamic();
}

export async function listGroupInvitesForOrganisation(
  ctx: DataContext,
  organisationUserId: number,
): Promise<GroupInviteRow[]> {
  return inviteSelect(ctx)
    .where(eq(organisationGroupInvites.organisationUserId, organisationUserId))
    .orderBy(desc(organisationGroupInvites.createdAt));
}

export async function listGroupInvitesForGroup(ctx: DataContext, groupId: number): Promise<GroupInviteRow[]> {
  return inviteSelect(ctx)
    .where(eq(organisationGroupInvites.groupId, groupId))
    .orderBy(desc(organisationGroupInvites.createdAt));
}

/** Deletes and answers the invitation, when it is this organisation's (or, with `groupId`, this group's). */
export async function takeGroupInvite(
  ctx: DataContext,
  inviteId: number,
  scope: { organisationUserId: number } | { groupId: number },
): Promise<Omit<GroupInviteRow, "groupName"> | null> {
  const rows = await ctx.tx
    .delete(organisationGroupInvites)
    .where(
      and(
        eq(organisationGroupInvites.id, inviteId),
        "organisationUserId" in scope
          ? eq(organisationGroupInvites.organisationUserId, scope.organisationUserId)
          : eq(organisationGroupInvites.groupId, scope.groupId),
      ),
    )
    .returning();
  return rows[0] ?? null;
}

/**
 * The organisation becomes the group's active admin: a new row, or the one it
 * had (expelled before, say) made active again. Run with no viewer by the
 * caller, after it took the invitation: the invitation is the authority.
 */
export async function makeGroupAdmin(ctx: DataContext, groupId: number, organisationUserId: number): Promise<boolean> {
  const rows = await ctx.tx
    .insert(memberships)
    .values({ groupId, userId: organisationUserId, role: "admin", status: "active", joinedAt: new Date() })
    .onConflictDoUpdate({
      target: [memberships.userId, memberships.groupId],
      set: { role: "admin", status: "active", joinedAt: new Date() },
      // A BAN HOLDS: an invitation left over from before it never lifts it.
      setWhere: sql`${memberships.status} <> 'banned'`,
    })
    .returning({ userId: memberships.userId });
  return rows.length > 0;
}

/** The organisation's membership status in a group, or null: for refusing a pointless or banned invitation. */
export async function groupStatusOf(ctx: DataContext, groupId: number, organisationUserId: number): Promise<string | null> {
  const [row] = await ctx.tx
    .select({ status: memberships.status, role: memberships.role })
    .from(memberships)
    .where(and(eq(memberships.groupId, groupId), eq(memberships.userId, organisationUserId)));
  if (!row) return null;
  return row.status === "active" && row.role === "admin" ? "admin" : row.status;
}

/* ------------------------------------------------- somebody else's MitID Erhverv (drizzle/0220) */

export interface ErhvervRequestRow {
  id: number;
  requesterId: number;
  expiresAt: Date;
  confirmedAt: Date | null;
  cvr: string | null;
  officialName: string | null;
  erhvervRole: ErhvervRole | null;
  erhvervSubjectHash: string | null;
  usedAt: Date | null;
  cancelledAt: Date | null;
  createdAt: Date;
}

function toRequest(r: typeof organisationErhvervRequests.$inferSelect): ErhvervRequestRow {
  return {
    id: r.id,
    requesterId: r.requesterId,
    expiresAt: r.expiresAt,
    confirmedAt: r.confirmedAt,
    cvr: r.cvr,
    officialName: r.officialName,
    erhvervRole: r.erhvervRole as ErhvervRole | null,
    erhvervSubjectHash: r.erhvervSubjectHash,
    usedAt: r.usedAt,
    cancelledAt: r.cancelledAt,
    createdAt: r.createdAt,
  };
}

/** Neither spent, withdrawn nor run out. */
const requestOpen = sql`${organisationErhvervRequests.usedAt} IS NULL AND ${organisationErhvervRequests.cancelledAt} IS NULL AND ${organisationErhvervRequests.expiresAt} > now()`;

export async function insertErhvervRequest(
  ctx: DataContext,
  input: { requesterId: number; tokenHash: string; expiresAt: Date },
): Promise<ErhvervRequestRow> {
  const rows = await ctx.tx.insert(organisationErhvervRequests).values(input).returning();
  return toRequest(rows[0]!);
}

/** The person's open requests, newest first. */
export async function listOpenErhvervRequests(ctx: DataContext, requesterId: number): Promise<ErhvervRequestRow[]> {
  const rows = await ctx.tx
    .select()
    .from(organisationErhvervRequests)
    .where(and(eq(organisationErhvervRequests.requesterId, requesterId), requestOpen))
    .orderBy(desc(organisationErhvervRequests.createdAt));
  return rows.map(toRequest);
}

/** An open request by its link's token hash. */
export async function findOpenErhvervRequestByToken(ctx: DataContext, tokenHash: string): Promise<ErhvervRequestRow | null> {
  const rows = await ctx.tx
    .select()
    .from(organisationErhvervRequests)
    .where(and(eq(organisationErhvervRequests.tokenHash, tokenHash), requestOpen))
    .limit(1);
  return rows[0] ? toRequest(rows[0]) : null;
}

/** An open request of this person's, by id. */
export async function findOpenErhvervRequest(ctx: DataContext, id: number, requesterId: number): Promise<ErhvervRequestRow | null> {
  const rows = await ctx.tx
    .select()
    .from(organisationErhvervRequests)
    .where(
      and(eq(organisationErhvervRequests.id, id), eq(organisationErhvervRequests.requesterId, requesterId), requestOpen),
    )
    .limit(1);
  return rows[0] ? toRequest(rows[0]) : null;
}

/**
 * MitID Erhverv gave the access: the business facts go on the request, and it
 * lives `ttlMs` from now for the requester to use. Only an open, unconfirmed
 * request; false otherwise (confirmed already, withdrawn, run out).
 */
export async function confirmErhvervRequest(
  ctx: DataContext,
  id: number,
  facts: { cvr: string; officialName: string; role: ErhvervRole; subjectHash: string },
  ttlMs: number,
): Promise<boolean> {
  const rows = await ctx.tx
    .update(organisationErhvervRequests)
    .set({
      confirmedAt: sql`now()`,
      cvr: facts.cvr,
      officialName: facts.officialName,
      erhvervRole: facts.role,
      erhvervSubjectHash: facts.subjectHash,
      expiresAt: new Date(Date.now() + ttlMs),
    })
    .where(and(eq(organisationErhvervRequests.id, id), isNull(organisationErhvervRequests.confirmedAt), requestOpen))
    .returning({ id: organisationErhvervRequests.id });
  return rows.length > 0;
}

/** A new link for an unconfirmed request: the old one stops working. */
export async function replaceErhvervRequestToken(
  ctx: DataContext,
  id: number,
  requesterId: number,
  tokenHash: string,
  expiresAt: Date,
): Promise<ErhvervRequestRow | null> {
  const rows = await ctx.tx
    .update(organisationErhvervRequests)
    .set({ tokenHash, expiresAt })
    .where(
      and(
        eq(organisationErhvervRequests.id, id),
        eq(organisationErhvervRequests.requesterId, requesterId),
        isNull(organisationErhvervRequests.confirmedAt),
        requestOpen,
      ),
    )
    .returning();
  return rows[0] ? toRequest(rows[0]) : null;
}

/** Withdrawn by the requester. Idempotent. */
export async function cancelErhvervRequest(ctx: DataContext, id: number, requesterId: number): Promise<void> {
  await ctx.tx
    .update(organisationErhvervRequests)
    .set({ cancelledAt: sql`now()` })
    .where(
      and(
        eq(organisationErhvervRequests.id, id),
        eq(organisationErhvervRequests.requesterId, requesterId),
        isNull(organisationErhvervRequests.usedAt),
        isNull(organisationErhvervRequests.cancelledAt),
      ),
    );
}

/** Spends a confirmed, open request of this person's. False when it is not (used, withdrawn, run out). */
export async function useErhvervRequest(ctx: DataContext, id: number, requesterId: number): Promise<boolean> {
  const rows = await ctx.tx
    .update(organisationErhvervRequests)
    .set({ usedAt: sql`now()` })
    .where(
      and(
        eq(organisationErhvervRequests.id, id),
        eq(organisationErhvervRequests.requesterId, requesterId),
        sql`${organisationErhvervRequests.confirmedAt} IS NOT NULL`,
        requestOpen,
      ),
    )
    .returning({ id: organisationErhvervRequests.id });
  return rows.length > 0;
}
