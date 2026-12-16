import { hashToken } from "../../auth/tokens.ts";
import { authRepo } from "../../data/index.ts";
import type { MembershipStatus } from "../../data/auth.ts";
import type { DataContext } from "../../data/context.ts";
import { isUniqueViolation } from "../../lib/pg-errors.ts";
import { inviteTokenFor, placeholderInviteHash, shortInviteToken } from "../auth/tokens.ts";

/** Why an address may not be invited into the group. Each names a `groupMessages` sentence. */
export type InviteRefusal =
  | "userBanned"
  | "userExpelled"
  | "userAlreadyMember"
  | "userAlreadyInvited"
  | "emailAlreadyInvited";

/**
 * ONE EMAIL INVITATION INTO ONE GROUP: the refusals, the row, its token, and
 * the `invited` placeholder for an address that has an account. Shared by
 * `POST /groups/{ref}/invites`, which turns a refusal into a 422. Notifying
 * and mailing stay with the caller.
 */
export async function inviteByEmail(
  ctx: DataContext,
  input: {
    groupId: number;
    inviterId: number;
    email: string;
    existingUser: { id: number } | null;
    /**
     * May this inviter invite back somebody the group EXPELLED? Admins only
     * (drizzle/0177): a member who may invite must not undo a moderator's
     * decision. Absent = yes, for callers that are admin-only already.
     */
    mayReinviteExpelled?: boolean;
  },
): Promise<{ refused: InviteRefusal } | { refused: null; id: number; createdAt: Date; token: string }> {
  const { groupId, email, existingUser } = input;
  const prior = existingUser
    ? ((await authRepo.findMembership(ctx, existingUser.id, groupId))?.status ?? null)
    : null;
  const refused = refusalFor(prior, input.mayReinviteExpelled);
  if (refused) return { refused };
  if (await authRepo.pendingInviteExists(ctx, groupId, email)) {
    return { refused: "emailAlreadyInvited" };
  }

  if (existingUser) {
    // The membership goes in as `invited`: it grants NOTHING (only `active`
    // does, src/db/visibility.ts) and is what accept flips.
    if (prior === "expelled") {
      await authRepo.reinviteExpelledMembership(ctx, existingUser.id, groupId);
    } else {
      /**
       * BEFORE THE INVITATION ROW, AND IN A SAVEPOINT: of two invitations of
       * one person at once (a double click, Sentry THETA-APP-9W) both pass
       * the check above, and the second insert meets the first's row. It is
       * refused as it would have been a moment later, with nothing written.
       */
      try {
        await ctx.tx.transaction((tx) =>
          authRepo.createMembership({ ...ctx, tx }, {
            userId: existingUser.id,
            groupId,
            status: "invited",
            role: "member",
          }),
        );
      } catch (error) {
        if (!isUniqueViolation(error, "memberships_user_id_group_id_key")) throw error;
        const now = (await authRepo.findMembership(ctx, existingUser.id, groupId))?.status ?? null;
        return { refused: refusalFor(now, input.mayReinviteExpelled) ?? "userAlreadyInvited" };
      }
    }
  }

  const invite = await authRepo.createInvite(ctx, {
    groupId,
    invitedById: input.inviterId,
    email,
    userId: existingUser?.id ?? null,
    placeholderHash: placeholderInviteHash(),
  });
  // The token is derived from the id, so the row has to exist first;
  // `token_hash` is NOT NULL, hence the placeholder. Two statements, one
  // transaction: see src/modules/auth/tokens.ts.
  const long = inviteTokenFor(invite.id);
  await authRepo.setInviteTokenHash(ctx, invite.id, hashToken(long));

  // What travels is the short form (OSO-1218): mail and notification alike.
  return { refused: null, id: invite.id, createdAt: invite.createdAt, token: shortInviteToken(invite.id, long) };
}

/**
 * EVERY REFUSAL THE LEGACY ROUTE MADE, KEPT. `expelled` is the one prior
 * status an invitation may overwrite, which is why it is the only one that
 * falls through this guard.
 */
function refusalFor(status: MembershipStatus | null, mayReinviteExpelled: boolean | undefined): InviteRefusal | null {
  if (status === "banned") return "userBanned";
  if (status === "expelled" && mayReinviteExpelled === false) return "userExpelled";
  if (status === "active" || status === "pending") return "userAlreadyMember";
  if (status === "invited") return "userAlreadyInvited";
  return null;
}
