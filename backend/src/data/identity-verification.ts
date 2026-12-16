import { and, asc, desc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import {
  heldConversationJoins,
  heldGroupCreations,
  heldJoins,
  thetaVerifications,
  userProfiles,
  users,
  verificationAnnouncements,
  verificationReplyTemplates,
  verificationRequestReplies,
  verificationRequests,
} from "../db/schema/index.ts";
import { USERS_ID, verificationMethodOf, type VerificationMethod } from "../db/verified.ts";
import { forgetSessionsOf } from "../auth/session-cache.ts";
import { findGroupInviteLinkByTokenHash, findPendingInviteByTokenHash } from "./auth.ts";
import { openSealedName } from "../modules/dms/sealed.ts";

export type { VerificationMethod };
import type { Locale } from "../lib/i18n.ts";
import { verificationPolicy } from "../modules/verification/policy.ts";
import { VERIFICATION_REQUEST_TAGS, type VerificationRequestTag } from "../modules/verification/tags.ts";
import type { DataContext } from "./context.ts";

/**
 * MANDATORY VERIFICATION (OSO-1577) — every read and write of its five tables
 * (drizzle/0152; none has RLS, see `src/db/schema/verification.ts`).
 *
 * WHO IS VERIFIED is written ONCE, in `verificationMethodOf` (src/db/verified.ts): MitID
 * (`user_profiles.verified_at`), a live "Verificeret af Theta" grant, or a
 * bot. The session lookup, the `Me` document, the join holds and the
 * announcement's recipient list all build on that one expression.
 */

/**
 * THE BACKSTOP UNDER EVERY JOIN PATH (OSO-1577). Thrown by the repository
 * functions that make somebody a member or an applicant (`authRepo.
 * createMembership`, `activateMembership`, `activateInvitedMembership`, the
 * open-link activation, `groupsRepo.insertMembership`) when verification is
 * mandatory and the person is not verified. `src/http/problems.ts` answers it
 * `403 identityVerificationRequired`.
 *
 * It should never be seen: each join path KEEPS the join before it gets here
 * (`modules/verification/held.ts`). It is what makes a path that forgot to a
 * refusal instead of a membership, which is how an event sign-up's "bliv
 * medlem" let an invited person in (review of #1021).
 */
export class HeldBackError extends Error {
  constructor() {
    super("verification is mandatory and this person is not verified");
    this.name = "HeldBackError";
  }
}

/** Whether the rule binds `userId` right now: it is enforced, and they are not verified. */
export async function isHeldBack(ctx: DataContext, userId: number): Promise<boolean> {
  if (!verificationPolicy().enforced) return false;
  return (await methodOf(ctx, userId)) === null;
}

export async function refuseHeldBack(ctx: DataContext, userId: number): Promise<void> {
  if (await isHeldBack(ctx, userId)) throw new HeldBackError();
}

export async function methodOf(ctx: DataContext, userId: number): Promise<VerificationMethod | null> {
  const rows = await ctx.tx
    .select({ method: verificationMethodOf(USERS_ID) })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return rows[0]?.method ?? null;
}

/** The live Theta grant's time per user, for the serializers that show the badge. */
export async function thetaVerifiedAtByUser(
  ctx: DataContext,
  userIds: number[],
): Promise<Map<number, Date>> {
  const unique = [...new Set(userIds)];
  if (unique.length === 0) return new Map();
  const rows = await ctx.tx
    .select({ userId: thetaVerifications.userId, grantedAt: thetaVerifications.grantedAt })
    .from(thetaVerifications)
    .where(and(inArray(thetaVerifications.userId, unique), isNull(thetaVerifications.revokedAt)));
  return new Map(rows.map((r) => [r.userId, r.grantedAt]));
}

// "Verificeret af Theta"

export type ThetaVerification = typeof thetaVerifications.$inferSelect;

export async function findLiveGrant(ctx: DataContext, userId: number): Promise<ThetaVerification | null> {
  const rows = await ctx.tx
    .select()
    .from(thetaVerifications)
    .where(and(eq(thetaVerifications.userId, userId), isNull(thetaVerifications.revokedAt)))
    .limit(1);
  return rows[0] ?? null;
}

/** Which account a CPR hash already verifies, if any: one CPR backs one live grant. */
export async function findLiveGrantByCprHash(
  ctx: DataContext,
  cprHash: string,
): Promise<ThetaVerification | null> {
  const rows = await ctx.tx
    .select()
    .from(thetaVerifications)
    .where(and(eq(thetaVerifications.cprHash, cprHash), isNull(thetaVerifications.revokedAt)))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * False when a unique index refused it: the person already holds a live
 * grant, or the CPR already backs one (two admins granting at the same
 * instant; the caller's own reads say which in every other case).
 */
export async function insertGrant(
  ctx: DataContext,
  input: { userId: number; cprHash: string | null; note: string | null; grantedById: number },
): Promise<boolean> {
  const rows = await ctx.tx
    .insert(thetaVerifications)
    .values(input)
    .onConflictDoNothing()
    .returning({ id: thetaVerifications.id });
  forgetSessionsOf(ctx.tx, input.userId);
  return rows.length > 0;
}

/**
 * Revoked rows are kept: who granted and revoked, when, and the note are the
 * audit trail. THE CPR HASH IS NOT: it goes with the revocation, because the
 * privacy policy promises that withdrawing consent removes what was stored
 * about the number. False when there was no live grant.
 */
export async function revokeGrant(ctx: DataContext, userId: number, revokedById: number): Promise<boolean> {
  const rows = await ctx.tx
    .update(thetaVerifications)
    .set({ revokedAt: new Date(), revokedById, cprHash: null })
    .where(and(eq(thetaVerifications.userId, userId), isNull(thetaVerifications.revokedAt)))
    .returning({ id: thetaVerifications.id });
  forgetSessionsOf(ctx.tx, userId);
  return rows.length > 0;
}

// The meeting request

export type VerificationRequest = typeof verificationRequests.$inferSelect;

export async function findOpenRequest(ctx: DataContext, userId: number): Promise<VerificationRequest | null> {
  const rows = await ctx.tx
    .select()
    .from(verificationRequests)
    .where(and(eq(verificationRequests.userId, userId), isNull(verificationRequests.closedAt)))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Null when the account already has an open one: `verification_requests_open_user_key`
 * decides, so two taps make one request.
 */
export async function createRequest(
  ctx: DataContext,
  input: { userId: number; reason: string },
): Promise<VerificationRequest | null> {
  const rows = await ctx.tx
    .insert(verificationRequests)
    .values({ ...input, consentAt: new Date() })
    .onConflictDoNothing()
    .returning();
  return rows[0] ?? null;
}

export async function closeOpenRequest(
  ctx: DataContext,
  userId: number,
  reason: "granted" | "verified",
  closedById: number | null,
): Promise<void> {
  const rows = await ctx.tx
    .update(verificationRequests)
    .set({ closedAt: new Date(), closedReason: reason, closedById, tag: null })
    .where(and(eq(verificationRequests.userId, userId), isNull(verificationRequests.closedAt)))
    .returning({ id: verificationRequests.id });
  await deleteRepliesOf(ctx, rows);
}

/** The tag and the replies are kept until the request is handled, as the privacy policy says. */
async function deleteRepliesOf(ctx: DataContext, requests: { id: number }[]): Promise<void> {
  if (requests.length === 0) return;
  await ctx.tx
    .delete(verificationRequestReplies)
    .where(inArray(verificationRequestReplies.requestId, requests.map((r) => r.id)));
}

export async function dismissRequest(ctx: DataContext, id: number, closedById: number): Promise<boolean> {
  const rows = await ctx.tx
    .update(verificationRequests)
    .set({ closedAt: new Date(), closedReason: "dismissed", closedById, tag: null })
    .where(and(eq(verificationRequests.id, id), isNull(verificationRequests.closedAt)))
    .returning({ id: verificationRequests.id });
  await deleteRepliesOf(ctx, rows);
  return rows.length > 0;
}

export interface OpenRequestRow {
  id: number;
  userId: number;
  firstName: string | null;
  lastName: string | null;
  name: string | null;
  email: string;
  reason: string;
  consentAt: Date;
  createdAt: Date;
  tag: VerificationRequestTag | null;
}

/** Every open request, oldest first, with who is asking. Admin only: the route says so. */
export async function listOpenRequests(ctx: DataContext): Promise<OpenRequestRow[]> {
  return ctx.tx
    .select({
      id: verificationRequests.id,
      userId: verificationRequests.userId,
      firstName: users.firstName,
      lastName: users.lastName,
      name: users.name,
      email: users.email,
      reason: verificationRequests.reason,
      consentAt: verificationRequests.consentAt,
      createdAt: verificationRequests.createdAt,
      tag: verificationRequests.tag,
    })
    .from(verificationRequests)
    .innerJoin(users, eq(users.id, verificationRequests.userId))
    .where(and(isNull(verificationRequests.closedAt), isNull(users.deletedAt)))
    .orderBy(asc(verificationRequests.createdAt), asc(verificationRequests.id));
}

/** False when the request is unknown or closed. */
export async function setRequestTag(ctx: DataContext, id: number, tag: VerificationRequestTag | null): Promise<boolean> {
  const rows = await ctx.tx
    .update(verificationRequests)
    .set({ tag })
    .where(and(eq(verificationRequests.id, id), isNull(verificationRequests.closedAt)))
    .returning({ id: verificationRequests.id });
  return rows.length > 0;
}

/** What a reply needs of an OPEN request: who to write to, in which language, and what they wrote. */
export async function findOpenRequestForReply(
  ctx: DataContext,
  id: number,
): Promise<{ email: string; name: string | null; locale: Locale | null; reason: string } | null> {
  const rows = await ctx.tx
    .select({ email: users.email, name: users.name, locale: users.locale, reason: verificationRequests.reason })
    .from(verificationRequests)
    .innerJoin(users, eq(users.id, verificationRequests.userId))
    .where(and(eq(verificationRequests.id, id), isNull(verificationRequests.closedAt), isNull(users.deletedAt)));
  return rows[0] ?? null;
}

export interface RequestReplyRow {
  id: number;
  requestId: number;
  subject: string;
  body: string;
  createdAt: Date;
  byId: number | null;
  byName: string | null;
}

/** The replies to every open request, oldest first. */
export async function listRepliesToOpenRequests(ctx: DataContext): Promise<RequestReplyRow[]> {
  return ctx.tx
    .select({
      id: verificationRequestReplies.id,
      requestId: verificationRequestReplies.requestId,
      subject: verificationRequestReplies.subject,
      body: verificationRequestReplies.body,
      createdAt: verificationRequestReplies.createdAt,
      byId: users.id,
      byName: users.name,
    })
    .from(verificationRequestReplies)
    .innerJoin(verificationRequests, eq(verificationRequests.id, verificationRequestReplies.requestId))
    .leftJoin(users, eq(users.id, verificationRequestReplies.repliedById))
    .where(isNull(verificationRequests.closedAt))
    .orderBy(asc(verificationRequestReplies.createdAt), asc(verificationRequestReplies.id));
}

export async function addRequestReply(
  ctx: DataContext,
  input: { requestId: number; subject: string; body: string; repliedById: number },
): Promise<void> {
  await ctx.tx.insert(verificationRequestReplies).values(input);
}

export type ReplyTemplate = Pick<typeof verificationReplyTemplates.$inferSelect, "tag" | "subject" | "body">;

const TEMPLATE_COLUMNS = {
  tag: verificationReplyTemplates.tag,
  subject: verificationReplyTemplates.subject,
  body: verificationReplyTemplates.body,
};

/** One per tag, blank where the row is gone (an emptied development database): saving makes it. */
export async function listReplyTemplates(ctx: DataContext): Promise<ReplyTemplate[]> {
  const rows = await ctx.tx.select(TEMPLATE_COLUMNS).from(verificationReplyTemplates);
  return VERIFICATION_REQUEST_TAGS.map((tag) => rows.find((r) => r.tag === tag) ?? { tag, subject: "", body: "" });
}

export async function saveReplyTemplate(
  ctx: DataContext,
  input: ReplyTemplate & { updatedById: number },
): Promise<ReplyTemplate> {
  const { tag, ...text } = input;
  const set = { ...text, updatedAt: new Date() };
  const rows = await ctx.tx
    .insert(verificationReplyTemplates)
    .values({ tag, ...set })
    .onConflictDoUpdate({ target: verificationReplyTemplates.tag, set })
    .returning(TEMPLATE_COLUMNS);
  return rows[0]!;
}

// Held joins

export type HeldJoin = typeof heldJoins.$inferSelect;
export type HeldJoinKind = "join" | "invite_link" | "invite" | "link_signup";

/**
 * How many failed runs a kept row gets before the sweep leaves it alone. A
 * row the group REFUSES is dropped at once; this is for the other failures (a
 * deadlock, a bug), which a fourth identical attempt would not fix.
 */
export const HELD_MAX_ATTEMPTS = 3;

/** A link or an invitation lets them straight in; the join button may mean the approval queue. */
const RANK = sql`CASE excluded.kind WHEN 'join' THEN 1 ELSE 2 END`;
const KEPT_RANK = sql`CASE ${heldJoins.kind} WHEN 'join' THEN 1 ELSE 2 END`;

/**
 * One per (person, group). Asking again replaces what was kept, EXCEPT that a
 * plain join press never replaces a kept link or invitation: that would turn
 * "straight in" into an application to an approval-required group (see
 * below for when it may). The
 * stronger intent wins whichever came first (`app_hold_link_invited_memberships`
 * holds the other direction for an open-link signup).
 */
export async function holdJoin(
  ctx: DataContext,
  input: {
    userId: number;
    groupId: number;
    kind: HeldJoinKind;
    tokenHash?: string | null;
    applicationAnswers?: Record<string, string> | null;
  },
): Promise<void> {
  const row = {
    kind: input.kind,
    tokenHash: input.tokenHash ?? null,
    applicationAnswers: input.applicationAnswers ?? null,
  };
  /**
   * ...WHILE THAT LINK OR INVITATION IS STILL GOOD. Once it is revoked or
   * spent, the kept row would be dropped when it is run and the person's later
   * join press would be lost with it, so a plain join replaces a dead one.
   * (An open-link signup's `link_signup` carries no token and is not looked
   * at here.)
   */
  if (input.kind === "join") {
    const kept = (
      await ctx.tx
        .select()
        .from(heldJoins)
        .where(and(eq(heldJoins.userId, input.userId), eq(heldJoins.groupId, input.groupId)))
        .limit(1)
    )[0];
    if (kept?.tokenHash != null && (kept.kind === "invite_link" || kept.kind === "invite")) {
      const live =
        kept.kind === "invite_link"
          ? await findGroupInviteLinkByTokenHash(ctx, kept.tokenHash)
          : await findPendingInviteByTokenHash(ctx, kept.tokenHash);
      if (!live) await ctx.tx.delete(heldJoins).where(eq(heldJoins.id, kept.id));
    }
  }
  await ctx.tx
    .insert(heldJoins)
    .values({ userId: input.userId, groupId: input.groupId, ...row })
    .onConflictDoUpdate({
      target: [heldJoins.userId, heldJoins.groupId],
      set: { ...row, attempts: 0 },
      setWhere: sql`${RANK} >= ${KEPT_RANK}`,
    });
}

/** An open-link signup's `invited` memberships, kept instead of activated (drizzle/0152). */
export async function holdLinkInvitedMemberships(ctx: DataContext, userId: number): Promise<void> {
  await ctx.tx.execute(sql`SELECT app_hold_link_invited_memberships(${userId})`);
}

/** `exhausted: false` leaves out the rows that have failed `HELD_MAX_ATTEMPTS` times (the sweep). */
export async function listHeldJoins(
  ctx: DataContext,
  userId: number,
  opts: { exhausted: boolean } = { exhausted: true },
): Promise<HeldJoin[]> {
  return ctx.tx
    .select()
    .from(heldJoins)
    .where(
      and(
        eq(heldJoins.userId, userId),
        opts.exhausted ? undefined : lt(heldJoins.attempts, HELD_MAX_ATTEMPTS),
      ),
    )
    .orderBy(asc(heldJoins.createdAt), asc(heldJoins.id));
}

/**
 * TAKE a kept join in order to run it: the row is deleted in the caller's
 * transaction, which is the one that then does the join. Two runs at once
 * (the grant, the sweep, the client's own call) therefore cannot both run it:
 * the second waits on the row, and finds it gone when the first commits. If
 * the join fails, the transaction rolls back and the row is there again.
 */
export async function claimHeldJoin(ctx: DataContext, id: number): Promise<HeldJoin | null> {
  const rows = await ctx.tx.delete(heldJoins).where(eq(heldJoins.id, id)).returning();
  return rows[0] ?? null;
}

/** Every `link_signup` row of a person, taken at once: one activation turns them all on. */
export async function claimLinkSignupJoins(ctx: DataContext, userId: number): Promise<HeldJoin[]> {
  return ctx.tx
    .delete(heldJoins)
    .where(and(eq(heldJoins.userId, userId), eq(heldJoins.kind, "link_signup")))
    .returning();
}

export async function deleteHeldJoin(ctx: DataContext, id: number): Promise<void> {
  await ctx.tx.delete(heldJoins).where(eq(heldJoins.id, id));
}

/** Count a failed run. Answers the new count, or null when the row is gone. */
export async function countHeldJoinFailure(ctx: DataContext, id: number): Promise<number | null> {
  const rows = await ctx.tx
    .update(heldJoins)
    .set({ attempts: sql`${heldJoins.attempts} + 1` })
    .where(eq(heldJoins.id, id))
    .returning({ attempts: heldJoins.attempts });
  return rows[0]?.attempts ?? null;
}

/** The person changed their mind (they left, or cancelled): nothing is kept for this group. True when a row went. */
export async function deleteHeldJoinFor(ctx: DataContext, userId: number, groupId: number): Promise<boolean> {
  const rows = await ctx.tx
    .delete(heldJoins)
    .where(and(eq(heldJoins.userId, userId), eq(heldJoins.groupId, groupId)))
    .returning({ id: heldJoins.id });
  return rows.length > 0;
}

/** The VIEWER's held joins with each group's name, a Skjult one included (`app_held_joins`). */
export async function listOwnHeldJoins(
  ctx: DataContext,
): Promise<{ groupId: number; groupName: string; kind: HeldJoinKind; createdAt: Date }[]> {
  const rows = (await ctx.tx.execute(
    sql`SELECT group_id, group_name, kind, created_at FROM app_held_joins()`,
  )) as unknown as {
    group_id: string | number;
    group_name: string;
    kind: HeldJoinKind;
    created_at: string | Date;
  }[];
  return [...rows].map((r) => ({
    groupId: Number(r.group_id),
    groupName: r.group_name,
    kind: r.kind,
    createdAt: new Date(r.created_at),
  }));
}

// Held conversation joins (OSO-1713)

export type HeldConversationJoin = typeof heldConversationJoins.$inferSelect;

/**
 * Keep a group conversation's invite link for somebody who cannot join yet:
 * unverified, or an account the link's signup has just made. One per (person,
 * conversation); following a newer link to the same conversation replaces it.
 */
export async function holdConversationJoin(
  ctx: DataContext,
  input: { userId: number; conversationId: number; tokenHash: string },
): Promise<void> {
  await ctx.tx
    .insert(heldConversationJoins)
    .values(input)
    .onConflictDoUpdate({
      target: [heldConversationJoins.userId, heldConversationJoins.conversationId],
      set: { tokenHash: input.tokenHash, attempts: 0 },
    });
}

/** As `listHeldJoins`. */
export async function listHeldConversationJoins(
  ctx: DataContext,
  userId: number,
  opts: { exhausted: boolean } = { exhausted: true },
): Promise<HeldConversationJoin[]> {
  return ctx.tx
    .select()
    .from(heldConversationJoins)
    .where(
      and(
        eq(heldConversationJoins.userId, userId),
        opts.exhausted ? undefined : lt(heldConversationJoins.attempts, HELD_MAX_ATTEMPTS),
      ),
    )
    .orderBy(asc(heldConversationJoins.createdAt), asc(heldConversationJoins.id));
}

/** TAKE the row in order to run it, as `claimHeldJoin`. */
export async function claimHeldConversationJoin(
  ctx: DataContext,
  id: number,
): Promise<HeldConversationJoin | null> {
  const rows = await ctx.tx.delete(heldConversationJoins).where(eq(heldConversationJoins.id, id)).returning();
  return rows[0] ?? null;
}

export async function deleteHeldConversationJoin(ctx: DataContext, id: number): Promise<void> {
  await ctx.tx.delete(heldConversationJoins).where(eq(heldConversationJoins.id, id));
}

/** The person changed their mind ("Fortryd"): nothing is kept for this conversation. True when a row went. */
export async function deleteHeldConversationJoinFor(
  ctx: DataContext,
  userId: number,
  conversationId: number,
): Promise<boolean> {
  const rows = await ctx.tx
    .delete(heldConversationJoins)
    .where(
      and(
        eq(heldConversationJoins.userId, userId),
        eq(heldConversationJoins.conversationId, conversationId),
      ),
    )
    .returning({ id: heldConversationJoins.id });
  return rows.length > 0;
}

/** Count a failed run, as `countHeldJoinFailure`. */
export async function countHeldConversationJoinFailure(ctx: DataContext, id: number): Promise<number | null> {
  const rows = await ctx.tx
    .update(heldConversationJoins)
    .set({ attempts: sql`${heldConversationJoins.attempts} + 1` })
    .where(eq(heldConversationJoins.id, id))
    .returning({ attempts: heldConversationJoins.attempts });
  return rows[0]?.attempts ?? null;
}

/**
 * The VIEWER's kept conversation joins, each with the conversation's name
 * (`app_held_conversation_joins`): not theirs to read by any other door until
 * they are in it. `name` is `null` for a conversation nobody has named.
 */
export async function listOwnHeldConversationJoins(
  ctx: DataContext,
): Promise<{ conversationId: number; name: string | null; createdAt: Date }[]> {
  const rows = (await ctx.tx.execute(
    sql`SELECT conversation_id, name, dek_wrapped, created_at FROM app_held_conversation_joins()`,
  )) as unknown as {
    conversation_id: string | number;
    name: string | null;
    dek_wrapped: string | null;
    created_at: string | Date;
  }[];
  return Promise.all(
    [...rows].map(async (r) => ({
      conversationId: Number(r.conversation_id),
      name: await openSealedName(Number(r.conversation_id), r.name, r.dek_wrapped),
      createdAt: new Date(r.created_at),
    })),
  );
}

// Held group creations

export type HeldGroupCreation = typeof heldGroupCreations.$inferSelect;

/** One per (person, group name): the form sent twice is one group. */
export async function holdGroupCreation(
  ctx: DataContext,
  input: Pick<HeldGroupCreation, "userId" | "groupName" | "groupDescription" | "privacyLevel">,
): Promise<void> {
  await ctx.tx
    .insert(heldGroupCreations)
    .values(input)
    .onConflictDoUpdate({
      target: [heldGroupCreations.userId, heldGroupCreations.groupName],
      set: { groupDescription: input.groupDescription, privacyLevel: input.privacyLevel },
    });
}

export async function listHeldGroupCreations(
  ctx: DataContext,
  userId: number,
  opts: { exhausted: boolean } = { exhausted: true },
): Promise<HeldGroupCreation[]> {
  return ctx.tx
    .select()
    .from(heldGroupCreations)
    .where(
      and(
        eq(heldGroupCreations.userId, userId),
        opts.exhausted ? undefined : lt(heldGroupCreations.attempts, HELD_MAX_ATTEMPTS),
      ),
    )
    .orderBy(asc(heldGroupCreations.createdAt), asc(heldGroupCreations.id));
}

/** As `claimHeldJoin`: taken in the transaction that makes the group, so it is made once. */
export async function claimHeldGroupCreation(ctx: DataContext, id: number): Promise<HeldGroupCreation | null> {
  const rows = await ctx.tx.delete(heldGroupCreations).where(eq(heldGroupCreations.id, id)).returning();
  return rows[0] ?? null;
}

export async function deleteHeldGroupCreation(ctx: DataContext, id: number): Promise<void> {
  await ctx.tx.delete(heldGroupCreations).where(eq(heldGroupCreations.id, id));
}

/** The person's own, by its id: they no longer want the group made. True when a row went. */
export async function deleteOwnHeldGroupCreation(ctx: DataContext, userId: number, id: number): Promise<boolean> {
  const rows = await ctx.tx
    .delete(heldGroupCreations)
    .where(and(eq(heldGroupCreations.id, id), eq(heldGroupCreations.userId, userId)))
    .returning({ id: heldGroupCreations.id });
  return rows.length > 0;
}

export async function countHeldGroupCreationFailure(ctx: DataContext, id: number): Promise<number | null> {
  const rows = await ctx.tx
    .update(heldGroupCreations)
    .set({ attempts: sql`${heldGroupCreations.attempts} + 1` })
    .where(eq(heldGroupCreations.id, id))
    .returning({ attempts: heldGroupCreations.attempts });
  return rows[0]?.attempts ?? null;
}

// The announcement

export type VerificationAnnouncement = typeof verificationAnnouncements.$inferSelect;

export async function findAnnouncement(
  ctx: DataContext,
  requiredFrom: string,
): Promise<VerificationAnnouncement | null> {
  const rows = await ctx.tx
    .select()
    .from(verificationAnnouncements)
    .where(eq(verificationAnnouncements.requiredFrom, requiredFrom))
    .limit(1);
  return rows[0] ?? null;
}

export async function latestAnnouncement(ctx: DataContext): Promise<VerificationAnnouncement | null> {
  const rows = await ctx.tx
    .select()
    .from(verificationAnnouncements)
    .orderBy(desc(verificationAnnouncements.sentAt))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Claim the one send for this date. Null when it was already claimed:
 * `verification_announcements_required_from_key` decides, so two presses of
 * the button send once.
 */
export async function claimAnnouncement(
  ctx: DataContext,
  input: { requiredFrom: string; sentById: number; recipientCount: number },
): Promise<VerificationAnnouncement | null> {
  const rows = await ctx.tx
    .insert(verificationAnnouncements)
    .values(input)
    .onConflictDoNothing()
    .returning();
  return rows[0] ?? null;
}

/** Give the send back: its job could not be enqueued, so nothing went out. */
export async function releaseAnnouncement(ctx: DataContext, id: number): Promise<void> {
  await ctx.tx.delete(verificationAnnouncements).where(eq(verificationAnnouncements.id, id));
}

/** Who the rule will bind: a person's live, activated account that is not verified. */
const UNVERIFIED_PERSON = sql`${users.deletedAt} IS NULL
  AND ${users.active} AND NOT ${users.staged} AND NOT ${users.isBot}
  AND (${users.suspendedTill} IS NULL OR ${users.suspendedTill} < now())
  AND ${verificationMethodOf(USERS_ID)} IS NULL`;

export async function countUnverified(ctx: DataContext): Promise<number> {
  const rows = await ctx.tx
    .select({ n: sql<number>`count(*)::int` })
    .from(users)
    .where(UNVERIFIED_PERSON);
  return rows[0]?.n ?? 0;
}

/**
 * How many people `listUnverifiedRecipientsForJob` would return right now:
 * the same WHERE, counted, so the number an admin confirms is the number the
 * job mails (give or take who verifies in between).
 */
export async function countAnnouncementRecipients(ctx: DataContext): Promise<number> {
  const rows = await ctx.tx
    .select({ n: sql<number>`count(*)::int` })
    .from(users)
    .where(UNVERIFIED_PERSON);
  return rows[0]?.n ?? 0;
}

/** For the announcement job (`withSystemData`): every unverified person, whatever group they are in. */
export async function listUnverifiedRecipientsForJob(
  ctx: DataContext,
): Promise<{ id: number; email: string; firstName: string | null; locale: Locale | null }[]> {
  return ctx.tx
    .select({ id: users.id, email: users.email, firstName: users.firstName, locale: users.locale })
    .from(users)
    .where(UNVERIFIED_PERSON)
    .orderBy(asc(users.id));
}

/**
 * For the sweep job (`withSystemData`): everybody who is NO LONGER HELD BACK
 * and still has something kept. That is somebody verified whose completion
 * was interrupted after the verification committed (there should be nobody),
 * and, when the rule is not enforced, everybody: clearing or moving the date
 * is the rollback, and it must not strand what was kept while it was on.
 */
export async function listReleasedWithHeldRowsForJob(ctx: DataContext): Promise<number[]> {
  // The rule is off (the date was cleared or moved forward): nobody is held
  // back, so everything kept is run, verified or not. Verified only by an
  // organisation's vouch (drizzle/0217): a join into a group it runs, and
  // nothing else (`completeHeld` runs no more than that).
  const released = sql`CASE WHEN app_vouched_only(h.user_id)
    THEN h.group_id IS NOT NULL AND h.kind <> 'link_signup' AND app_vouched_scope_has(h.user_id, h.group_id)
    ELSE ${verificationPolicy().enforced ? sql`${verificationMethodOf(sql`h.user_id`)} IS NOT NULL` : sql`true`} END`;
  // ACTIVE accounts only: a conversation link's signup (OSO-1713) and an
  // invitation's signup through a copied link (OSO-2228) keep their row from
  // the moment the form is sent, before the address is proven, and with the
  // rule off that account would otherwise be run here.
  const rows = (await ctx.tx.execute(sql`
    SELECT DISTINCT h.user_id
      FROM (SELECT user_id, group_id, kind FROM held_joins WHERE attempts < ${HELD_MAX_ATTEMPTS}
            UNION ALL
            SELECT user_id, NULL::bigint, NULL::text FROM held_group_creations WHERE attempts < ${HELD_MAX_ATTEMPTS}
            UNION ALL
            SELECT user_id, NULL::bigint, NULL::text FROM held_conversation_joins WHERE attempts < ${HELD_MAX_ATTEMPTS}) h
      JOIN users hu ON hu.id = h.user_id AND hu.active
     WHERE ${released}
     ORDER BY h.user_id`)) as unknown as { user_id: string | number }[];
  return [...rows].map((r) => Number(r.user_id));
}

/** `user_profiles.verified_at`, for the admin's person card. */
export async function mitIdVerifiedAt(ctx: DataContext, userId: number): Promise<Date | null> {
  const rows = await ctx.tx
    .select({ verifiedAt: userProfiles.verifiedAt })
    .from(userProfiles)
    .where(eq(userProfiles.userId, userId))
    .limit(1);
  return rows[0]?.verifiedAt ?? null;
}
