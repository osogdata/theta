import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { holdUntilFloor } from "../../auth/password.ts";
import { chargeAuthAttempt } from "../../auth/rate-limit.ts";
import { hashToken } from "../../auth/tokens.ts";
import { isKnownKeyId } from "../../crypto/keys.ts";
import { authRepo, groupsRepo, identityVerificationRepo, usersRepo, type DataContext } from "../../data/index.ts";
import type { GroupAccessRow } from "../../data/groups.ts";
import {
  AUTHENTICATED,
  defineRoute,
  groupExists,
  groupVisible,
  PUBLIC,
  VIEWER_SCOPED,
} from "../../http/define-route.ts";
import { ok } from "../../http/envelope.ts";
import { requireGroupScope } from "../../http/group-scope.ts";
import { currentLocale, withLocale, t, type Locale } from "../../lib/i18n.ts";
import { Problem } from "../../http/problems.ts";
import { groupInviteLinkUrl, groupLinkSignupUrl } from "../../modules/auth/links.ts";
import {
  expandInviteToken,
  groupInviteLinkTokenFor,
  mintEmailToken,
  placeholderInviteLinkHash,
  shortInviteToken,
} from "../../modules/auth/tokens.ts";
import { canAdminister, canInvite } from "../../modules/groups/access.ts";
import { refuseOutsideVouchScope } from "../../modules/organisations/vouch-scope.ts";
import { refuseReviewAccount } from "../../modules/users/review-account.ts";
import { isHeldBack } from "../../modules/verification/policy.ts";
import { groupMentions, groupSummary, renderDescription } from "../../modules/groups/serialize.ts";
import { joinParentChain, missingParents, parentChain } from "../../modules/groups/parent-chain.ts";
import { serializeGroupInviteLink } from "../../modules/groups/serialize-invite.ts";
import { mediaUrlV1VariantOrNull } from "../../modules/media/sign-url.ts";
import { publicTierSet } from "../../modules/media/tier.ts";
import { SQUARE_VARIANT_2X } from "../../modules/media/variants.ts";
import {
  buildGroupLinkActivationEmail,
  buildGroupLinkExistingUserEmail,
  mailedInTx,
  type ComposedEmail,
} from "../../modules/mail/index.ts";
import {
  GroupInviteLinkRegistrationBodySchema,
  GroupInviteLinkSchema,
  InviteAcceptedSchema,
  InviteLinkSchema,
  PublicGroupInviteLinkSchema,
} from "../../schemas/invites.ts";
import groupMessages from "../../messages/groups.ts";
import sharedMessages from "../../messages/shared.ts";

/**
 * THE OPEN INVITATION LINK — OSO-409
 *
 * `invites.ts` is one address, one use, sent by us. This is the other shape:
 * ONE URL per group that an admin posts wherever people are — a social media
 * group, a newsletter, a poster — that anybody holding may follow to create an
 * account and land inside the group.
 *
 * Everything below follows from ONE difference: an emailed invitation PROVES
 * an address (we sent it there), and an open link proves nothing at all. (Nor
 * does an email invitation's link copied by its admin, which signs up the way
 * an open link does: OSO-2228, `POST /registrations`.)
 *
 * 1. Signup through a link cannot sign you in. `POST /registrations` creates
 * the account ACTIVE and starts a session, and says why: "the only way to reach
 * this endpoint is with an invitation an admin sent to that exact address, so
 * the address is already proven". Through an open link that sentence is false —
 * the holder may type anybody's address — so the account is created INACTIVE
 * with an `invited` membership, and an activation mail is what turns both on.
 * That mail is the proof.
 *
 * This is the first thing in the service to mint a `signup`-scoped email
 * token; `buildActivationEmail` and `POST /registrations/activate` have been
 * built, tested and unreachable since the port.
 *
 * 2. The `409` on a taken address would be an oracle here. `POST
 * /registrations` answers `409 conflict` for an address that already has an
 * account, and its header defends that carefully: reaching the branch takes a
 * token minted FOR that address, so it discloses nothing to anyone who did not
 * already know. An open link is held by anyone, so the same branch would answer
 * "does <address> have a Theta account?" for any address a stranger cares to
 * type.
 *
 * So this route answers `202` and NOTHING ELSE, for a new address and a taken
 * one alike, and the difference is mailed rather than returned: an activation
 * link, or "you already have an account, here is the group". A stranger learns
 * nothing; the person who owns the address learns everything.
 *
 * 3. Revoking is the point, so it is one predicate. The token is derived from
 * the row id (`groupInviteLinkTokenFor`), so it can never be un-derived.
 * `revoked_at IS NULL` lives inside `app_group_invite_link_by_token_hash`
 * (drizzle/0027) — the only lookup any of the token routes below performs — so
 * a revoked link stops resolving everywhere at once, including for somebody who
 * already had the page open.
 */

const RefParams = z.object({
  ref: z.string().min(1).meta({ description: "Group id or slug" }),
});

const LinkParams = z.object({
  id: z.coerce.number().int().positive(),
});

/** Not shape-checked, for the reason `invites.ts` gives: a 400 would be a hint. */
const TokenParams = z.object({
  token: z.string().min(1).max(512),
});

/** The same 48 hours `sessions.ts` gives a password reset. */
const EMAIL_TOKEN_TTL_MS = 48 * 60 * 60 * 1000;

export async function inviteLinkRoutes(app: FastifyInstance): Promise<void> {
  /* the admin read */

  defineRoute(app, {
    method: "GET",
    url: "/groups/:ref/invite-link",
    visibility: groupVisible,
    summary: "Gruppens åbne invitationslink.",
    description:
      "Group ADMINS only; everyone below gets the same `404` the invitation " +
      "list gives (D7). `data` is `null` when the group has no live link — " +
      "'no link yet' is a state of the screen, not an error. NO URL AND NO " +
      "TOKEN IN THE PAYLOAD (A9). The admin screen shows the URL, but it asks " +
      "`POST /invite-links/{id}/link` for it: this is the read a proxy may " +
      "cache and every access log records.",
    schema: { params: RefParams },
    response: { data: GroupInviteLinkSchema.nullable() },
    handler: async (request) => {
      const { access } = requireGroupScope(request);
      // Whoever may invite sees the live link (drizzle/0177), to copy it.
      if (!canInvite(access)) throw new Problem("notFound");

      const link = await request.data(async (ctx) => {
        const row = await authRepo.findLiveGroupInviteLink(ctx, access.groupId);
        return row ? await serialize(ctx, row) : null;
      });

      return ok(link);
    },
  });

  /* the create */

  defineRoute(app, {
    method: "POST",
    url: "/groups/:ref/invite-link",
    visibility: groupExists,
    status: 201,
    summary: "Opret gruppens åbne invitationslink.",
    description:
      "At most one live link per group. NO `Idempotency-Key`, and it needs " +
      "none: `group_invite_links_one_live_idx` is a partial unique index, so " +
      "a double-submit loses the insert and is answered with the link that " +
      "won — which is the same link it would have been shown anyway. The URL " +
      "is NOT in this response; ask `POST /invite-links/{id}/link` for it.",
    schema: { params: RefParams },
    response: { data: GroupInviteLinkSchema },
    handler: async (request, reply) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const { access } = requireGroupScope(request);
      if (!canInvite(access)) {
        throw new Problem("forbidden", {
          message: t(groupMessages).noRightToInvite,
        });
      }

      const link = await request.data(async (ctx) => {
        await refuseReviewAccount(ctx, user.id);
        const created = await authRepo.createGroupInviteLink(ctx, {
          groupId: access.groupId,
          createdById: user.id,
          placeholderHash: placeholderInviteLinkHash(),
        });

        if (created) {
          // The token is a function of the id, so the row has to exist first —
          // the same two statements in one transaction `createInvite` does.
          await authRepo.setGroupInviteLinkTokenHash(
            ctx,
            created.id,
            hashToken(groupInviteLinkTokenFor(created.id)),
          );
        }

        // Either the row just written, or the one that beat it to the index.
        const row = await authRepo.findLiveGroupInviteLink(ctx, access.groupId);
        if (!row) throw new Problem("conflict");
        return serialize(ctx, row);
      });

      /**
       * The GROUP-scoped read, because that is the only route that serves this
       * resource — there is no `GET /invite-links/{id}`, and a Location header
       * naming one would send a client that follows it to a 404.
       */
      void reply.header("Location", `/api/v1/groups/${request.params.ref}/invite-link`);
      return ok(link);
    },
  });

  /* the mint */

  defineRoute(app, {
    method: "POST",
    url: "/invite-links/:id/link",
    /**
     * AUTHENTICATED and then admin-checked in the handler, for the reason
     * `invites.ts` gives at length: the URL carries no `:ref`, so it cannot
     * declare a group rule, and `installRouteGuard` refuses one at boot rather
     * than letting a route look guarded and not be. A link somebody may not
     * administer is `404`, not `403` — the ids are sequential and walkable.
     */
    visibility: AUTHENTICATED,
    summary: "Hent linkets URL.",
    description:
      "The one place this token leaves the server. Re-derivable rather than " +
      "'once' (the token is a key-ring HMAC of the id), so what the POST " +
      "buys is that a standing credential into the group is never in the " +
      "documents that are listed, cached and logged as reads — it is asked " +
      "for, by one screen, for one link.",
    schema: { params: LinkParams },
    response: { data: InviteLinkSchema },
    handler: async (request) => {
      const url = await request.data(async (ctx) => {
        const link = await requireLink(ctx, request.params.id, canInvite);
        return { url: groupInviteLinkUrl(await liveLinkToken(ctx, link)) };
      });
      return ok(url);
    },
  });

  /* the revoke */

  defineRoute(app, {
    method: "DELETE",
    url: "/invite-links/:id",
    visibility: AUTHENTICATED,
    summary: "Slet linket.",
    description:
      "204. A STAMP, NOT A DELETE: the row is what remembers who the link " +
      "brought in, and the memberships it created stay — revoking a link " +
      "closes the door, it does not expel the people who already walked " +
      "through it. Revoking a link that is already revoked is `404`.",
    schema: { params: LinkParams },
    response: { noContent: true },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");

      await request.data(async (ctx) => {
        const link = await requireLink(ctx, request.params.id, canAdminister);
        const revoked = await authRepo.revokeGroupInviteLink(ctx, link.id, user.id);
        if (!revoked) throw new Problem("notFound");
      });
    },
  });

  /* the token read */

  defineRoute(app, {
    method: "GET",
    url: "/invite-links/token/:token",
    /**
     * PUBLIC, and it has to be — following the link before you have an account
     * is the entire feature. Resolves a SECRET group for a caller RLS hides it
     * from (A10), through token-keyed capability functions.
     */
    // VIEWER_SCOPED since OSO-1452: `alsoJoins` depends on who asks.
    visibility: VIEWER_SCOPED,
    summary: "Se hvilken gruppe et invitationslink fører til.",
    description:
      "The group's card and who is inviting: name, slug, id, privacy level, " +
      "cover (its square) and description (as HTML), and the link creator's " +
      "name and avatar (`null` once that account is deleted). OSO-1556: what a " +
      "pasted link unfurls into. The holder is one tap from membership, so " +
      "withholding the card protects nothing. A revoked or unknown token is " +
      "the SAME `404`: telling them apart would confirm to a stranger that a " +
      "group by this name once had an open link, which is what revoking was " +
      "meant to stop. OSO-1495 (D9): `alsoJoins` names the parents that joining " +
      "through it also joins.",
    schema: { params: TokenParams },
    response: { data: PublicGroupInviteLinkSchema },
    handler: async (request) => {
      const tokenHash = hashToken(expandInviteToken("group-invite-link", request.params.token));
      const target = await request.data(async (ctx) => {
        const [link, preview] = await Promise.all([
          authRepo.findGroupInviteLinkByTokenHash(ctx, tokenHash),
          authRepo.groupInviteLinkPreviewByTokenHash(ctx, tokenHash),
        ]);
        if (!link || !preview) return null;
        // The shell rule: `null` for a members-only target the viewer is
        // outside, whose description the D9 page does not show.
        const description = await groupsRepo.findGroupDescription(ctx, link.groupId);
        const creatorId = await authRepo.groupInviteLinkCreatorByTokenHash(ctx, tokenHash);
        const [people, publicCovers, alsoJoins, mentions] = await Promise.all([
          usersRepo.userSummariesByIds(ctx, creatorId == null ? [] : [creatorId]),
          // The cover's tier is the shell rule's, never restated from the
          // privacy level (see `coverIsPublic` in groups.ts).
          publicTierSet(ctx, [preview.coverImageId]),
          missingParents(ctx, link.groupId, request.optionalUser()?.id ?? null),
          groupMentions(ctx, [{ description }]),
        ]);
        const creator = creatorId == null ? undefined : people.get(creatorId);
        return {
          ...link,
          ...preview,
          coverImageUrl: mediaUrlV1VariantOrNull(
            preview.coverImageId,
            SQUARE_VARIANT_2X,
            preview.coverImageId != null && publicCovers.has(preview.coverImageId),
          ),
          inviter: creator ? { name: creator.name ?? "", avatar: creator.avatar } : null,
          descriptionHtml: renderDescription(description, mentions).descriptionHtml,
          alsoJoins,
        };
      });
      if (!target) throw new Problem("notFound");
      return ok({
        groupName: target.groupName,
        groupSlug: target.groupSlug,
        groupId: target.groupId,
        groupPrivacyLevel: target.privacyLevel,
        groupCoverImageUrl: target.coverImageUrl,
        groupDescriptionHtml: target.descriptionHtml,
        inviter: target.inviter,
        alsoJoins: target.alsoJoins,
        // Deprecated since OSO-1495: the join now joins the parents too.
        parentRequired: null,
      });
    },
  });

  /* the join */

  defineRoute(app, {
    method: "POST",
    url: "/invite-links/token/:token/join",
    unverified: "allowed",
    // The link's group decides, below (drizzle/0211).
    vouched: "handler",
    visibility: AUTHENTICATED,
    summary: "Bliv medlem via invitationslinket.",
    description:
      "For somebody who ALREADY has an account. Idempotent: an existing " +
      "member gets the group back rather than an error, which is what a " +
      "double-tap and a re-followed link both are. A BANNED or EXPELLED " +
      "person is refused — an open link is not a way back into a group you " +
      "were removed from. Answers with the group so the client routes " +
      "straight into it.",
    schema: { params: TokenParams },
    response: { data: InviteAcceptedSchema },
    handler: async (request) => {
      const viewer = request.optionalUser();
      if (!viewer) throw new Problem("unauthenticated");

      const tokenHash = hashToken(expandInviteToken("group-invite-link", request.params.token));

      /**
       * OSO-1577: an unverified person's join is KEPT, not made (committed
       * before the refusal, which would roll it back). A dead link, somebody
       * already in, and somebody removed from the group go on to the ordinary
       * path, which answers them as it does.
       */
      const held = await request.data(async (ctx) => {
        // An account an organisation vouches for joins only the groups it runs (drizzle/0211).
        if (request.authVerification === "organisation") {
          const target = await authRepo.findGroupInviteLinkByTokenHash(ctx, tokenHash);
          if (target) await refuseOutsideVouchScope(request, ctx, "group", [target.groupId]);
        }
        if (!(await isHeldBack(ctx, viewer.id))) return false;
        const target = await authRepo.findGroupInviteLinkByTokenHash(ctx, tokenHash);
        if (!target) return false;
        const existing = await authRepo.findMembership(ctx, viewer.id, target.groupId);
        if (existing?.status === "active" || existing?.status === "banned" || existing?.status === "expelled") {
          return false;
        }
        await refuseReviewAccount(ctx, viewer.id);
        await identityVerificationRepo.holdJoin(ctx, {
          userId: viewer.id,
          groupId: target.groupId,
          kind: "invite_link",
          tokenHash,
        });
        return true;
      });
      if (held) throw new Problem("joinHeld");

      const result = await request.data((ctx) => joinThroughInviteLink(ctx, tokenHash, viewer.id));

      return ok(result);
    },
  });

  /* the signup */

  defineRoute(app, {
    method: "POST",
    url: "/invite-links/token/:token/registrations",
    unverified: "allowed",
    visibility: PUBLIC,
    status: 202,
    summary: "Opret konto via et åbent invitationslink.",
    description:
      "202 AND AN EMPTY BODY, always — for a new address and for one that " +
      "already has an account. See this file's header: returning the `409` " +
      "`POST /registrations` returns would turn a link anybody may hold into " +
      "an oracle for whether any address has a Theta account. The account is " +
      "created INACTIVE with an `invited` membership; the activation mail " +
      "turns both on, because an open link proves no address. The password " +
      "is hashed BEFORE the branches, so every outcome costs the same.",
    schema: { params: TokenParams, body: GroupInviteLinkRegistrationBodySchema },
    response: { data: z.null() },
    handler: async (request) => {
      await signUpThroughLink(request, expandInviteToken("group-invite-link", request.params.token), {
        find: async (ctx, hash) => {
          const target = await authRepo.findGroupInviteLinkByTokenHash(ctx, hash);
          return target;
        },
        created: async (ctx, userId, target) => {
          /**
           * `invited`, NOT `active`. An `invited` membership grants nothing
           * (src/db/visibility.ts) and is the same placeholder an emailed
           * invitation to an existing account leaves behind. Creating it active
           * would put an unproven stranger in the group's member list the
           * moment they submitted a form — and the account cannot hold a session
           * until it is activated anyway, so there would be nobody to see it.
           * `POST /registrations/activate` flips it.
           */
          await authRepo.createMembership(ctx, {
            userId,
            groupId: target.groupId,
            status: "invited",
            role: "member",
          });
          await authRepo.recordGroupInviteLinkJoin(ctx, target.linkId, userId);
        },
        existingUserMail: (target, to) =>
          buildGroupLinkExistingUserEmail({
            to,
            groupName: target.groupName,
            url: groupInviteLinkUrl(request.params.token),
          }),
        activationMail: (target, to, url) =>
          buildGroupLinkActivationEmail({ to, groupName: target.groupName, url }),
      });
      return ok(null);
    },
  });
}

/**
 * JOIN THROUGH A GROUP'S OPEN LINK, as `userId`, who is the transaction's
 * viewer. A function since OSO-1577 so that a join kept for an unverified
 * person runs through exactly this once they are verified
 * (`verification-completion.ts`). `tokenHash` is the hash of the LONG token.
 */
export async function joinThroughInviteLink(
  ctx: DataContext,
  tokenHash: string,
  userId: number,
): Promise<z.infer<typeof InviteAcceptedSchema>> {
  const target = await authRepo.findGroupInviteLinkByTokenHash(ctx, tokenHash);
  if (!target) throw new Problem("notFound");


  // A double tap: the second waits here and then finds the member.
  await groupsRepo.lockMembershipJoin(ctx, target.groupId, userId);
  const existing = await authRepo.findMembership(ctx, userId, target.groupId);
  if (existing?.status !== "active") await refuseReviewAccount(ctx, userId);
  if (existing?.status === "banned" || existing?.status === "expelled") {
    throw new Problem("forbidden", {
      message: t(sharedMessages).noAccessToGroup,
    });
  }
  /**
   * OSO-1495 (D9 revised): a members-only sub-group's link first joins
   * the parents it requires, root first, so the parent guard admits the
   * sub-group row below.
   */
  const alsoJoined =
    existing?.status === "active"
      ? []
      : await joinParentChain(ctx, {
          groupId: target.groupId,
          subGroupName: target.groupName,
          userId: userId,
          invitedById: await authRepo.groupInviteLinkCreatorByTokenHash(ctx, tokenHash),
        });

  if (!existing) {
    await authRepo.createMembership(ctx, {
      userId: userId,
      groupId: target.groupId,
      status: "active",
      role: "member",
      joinedAt: new Date(),
    });
  } else if (existing.status !== "active") {
    await authRepo.activateMembership(ctx, userId, target.groupId);
  }

  await authRepo.recordGroupInviteLinkJoin(ctx, target.linkId, userId);

  return {
    group: groupSummary({ id: target.groupId, name: target.groupName }),
    alsoJoined,
  };
}

/**
 * WHAT ONE KIND OF LINK BRINGS TO THE SIGNUP BELOW — the group's open link
 * (above) and a member's personal link (`personal-invite-links.ts`, OSO-454).
 * Everything else about signing up through a link anybody may hold — the
 * `202` for every outcome, the floor, the inactive account, the resend — is
 * one piece of code, so the two cannot drift apart on any of it.
 */
export interface LinkSignup<T> {
  /** The live link a token hash names, or null — a dead link is the one `404`. */
  find: (ctx: DataContext, tokenHash: string) => Promise<T | null>;
  /** Extra columns on the new account (who invited it). */
  newUser?: (target: T) => Pick<authRepo.NewUser, "invitedById" | "inviteLinkId">;
  /** The new, still inactive account exists: tie it to the link. */
  created?: (ctx: DataContext, userId: number, target: T) => Promise<void>;
  /** The whole answer to an address that already has an account. */
  existingUserMail: (target: T, to: string) => ComposedEmail;
  /** The mail that sets the password and activates. */
  activationMail: (target: T, to: string, url: string) => ComposedEmail;
}

/**
 * Sign up through a link. Answers nothing — the caller's `202` is the same for
 * every outcome, see this file's header.
 */
export async function signUpThroughLink<T>(
  request: FastifyRequest<{ Body: z.infer<typeof GroupInviteLinkRegistrationBodySchema> }>,
  token: string,
  spec: LinkSignup<T>,
): Promise<void> {
  const { email, firstName, lastName } = request.body;

  chargeAuthAttempt(request, "registration", email);

  /**
   * NO PASSWORD IS TAKEN HERE AT ALL — see
   * `GroupInviteLinkRegistrationBody`. The form is filled in by whoever
   * holds the link, so a credential accepted from it would be a credential
   * a stranger chose for an account bound to somebody else's address.
   *
   * WHICH REMOVES THE ARGON2 CALL THIS HANDLER USED TO OPEN WITH, and that
   * call was load-bearing: it was what made "address taken" cost the same
   * as a real signup. So the floor is taken explicitly instead. The three
   * paths below do visibly different amounts of database work — one row
   * versus five — and the empty `202` that refuses to say which happened
   * is worth nothing if a stopwatch can tell them apart.
   */
  const startedAt = process.hrtime.bigint();

  // Whichever mail the body returns is queued in this transaction: an account
  // that rolled back is not mailed, and one that was created is.
  await request.data((ctx) => mailedInTx(ctx, request.log, async (): Promise<ComposedEmail | null> => {
    const target = await spec.find(ctx, hashToken(token));
    /**
     * The DEAD LINK is the one thing this route is allowed to be specific
     * about, and it is not an oracle: the caller is asking about a token
     * they hold, not about somebody else's address. Answering 202 here
     * would leave a person filling in a form that can never work.
     */
    if (!target) throw new Problem("notFound");

    const existing = await authRepo.findUserByEmail(ctx, email);

    /**
     * AN INACTIVE ACCOUNT IS NOT "YOU ALREADY HAVE AN ACCOUNT" — IT IS
     * THIS FLOW, HALF FINISHED.
     *
     * The only thing that creates one is a link signup whose activation
     * mail was never answered: spam folder, or the 48 hours ran out. Told
     * "log ind", that person is stranded for good, and every road out is
     * closed by design — sign-in refuses an inactive account
     * (`sessions.ts`), password reset deliberately says nothing for one,
     * and THIS ROUTE is the only place in the service that mints a
     * `signup` token, so there is no resend anywhere. So resend it here.
     *
     * Still the same `202` and still the same silence: which of the three
     * mails went out is not in the response, only in the inbox.
     *
     * WORDED FOR NO LINK AT ALL. Nothing from THIS link is recorded here — no
     * `invited` membership, no inviter — and must not be: a stranger typing a
     * half-finished account's address into some other group's form would
     * otherwise steer what its activation joins. Activation delivers what the
     * ORIGINAL signup recorded, so a mail naming this link's group or inviter
     * would promise what will not happen. "Choose a password" is the one
     * promise that holds for every link.
     */
    if (existing?.active === false) {
      return resendActivation(
        ctx,
        existing.id,
        email,
        existing.locale ?? currentLocale(),
        (url) => buildGroupLinkActivationEmail({ to: email, url }),
        // An event sign-up's account (OSO-785) is created nameless: the name
        // typed here rides on the token, and activation gives it to an
        // account that still has none — never renaming one that has.
        { firstName, lastName },
      );
    }

    if (existing) {
      /**
       * NO ACCOUNT, NO MEMBERSHIP, NO PASSWORD CHANGE — this branch must
       * not let a stranger touch somebody else's account with nothing but
       * their address. All it does is mail the owner the link, and the
       * owner decides.
       */
      return withLocale(existing.locale, () => spec.existingUserMail(target, email));
    }

    const user = await authRepo.createUser(ctx, {
      firstName,
      lastName,
      email,
      // No credential yet, on purpose: whoever opens the mail sets it.
      passwordHash: null,
      active: false,
      ...spec.newUser?.(target),
    });
    await authRepo.ensureProfile(ctx, user.id);
    await spec.created?.(ctx, user.id, target);

    /**
     * The account's language stays unchosen (`null`): only the setting
     * stores one, never a guess. The activation mail answers THIS request,
     * so it speaks the page's language, like an error message would.
     */
    return resendActivation(ctx, user.id, email, currentLocale(), (url) =>
      spec.activationMail(target, email, url),
    );
  }));

  // Every outcome released at the same age — see `startedAt` above.
  await holdUntilFloor(startedAt);
}

// Shared

/**
 * Mint a `signup` token for this account and compose the mail that spends it.
 * Shared by the account this call just created and the one an earlier call
 * created and never got activated — the two differ in nothing the recipient
 * can see, which is the point. And by "Send et nyt link" on an expired
 * activation page (OSO-1237, `registrations.ts`).
 */
export async function resendActivation(
  ctx: DataContext,
  userId: number,
  email: string,
  /** The mail's language: the account's if it chose one, else this request's. */
  locale: Locale,
  compose: (url: string) => ComposedEmail,
  /** The name this form was given, for activation to give a nameless account. */
  name?: { firstName: string; lastName: string },
): Promise<ComposedEmail> {
  const emailToken = mintEmailToken();
  await authRepo.createEmailToken(ctx, {
    userId,
    email,
    tokenHash: hashToken(emailToken),
    scope: "signup",
    ...name,
    expiresAt: new Date(Date.now() + EMAIL_TOKEN_TTL_MS),
  });
  return withLocale(locale, () => compose(groupLinkSignupUrl(emailToken)));
}

/** The link plus its creator, through the shared batched identity reader. */
async function serialize(
  ctx: Parameters<typeof usersRepo.userSummariesByIds>[0],
  row: authRepo.GroupInviteLinkRow,
) {
  const people = await usersRepo.userSummariesByIds(
    ctx,
    row.createdById == null ? [] : [row.createdById],
  );
  return serializeGroupInviteLink(
    row,
    row.createdById == null ? null : (people.get(row.createdById) ?? null),
    await parentChain(ctx, row.groupId),
  );
}

/**
 * The link, if `may` admits the viewer in ITS group — otherwise the `404` that
 * a link they may not touch deserves. Copying asks `canInvite` (drizzle/0177),
 * deleting `canAdminister`. A REVOKED link is `404` too: there is nothing left
 * to do to it, and its id is as walkable as a live one's.
 */
async function requireLink(
  ctx: Parameters<typeof authRepo.findGroupInviteLinkById>[0],
  linkId: number,
  may: (access: GroupAccessRow) => boolean,
): Promise<{ id: number; groupId: number; tokenKeyId: string }> {
  const link = await authRepo.findGroupInviteLinkById(ctx, linkId);
  if (!link || link.revokedAt != null) throw new Problem("notFound");
  const access = await groupsRepo.loadGroupAccess(ctx, link.groupId);
  if (!access || !may(access)) throw new Problem("notFound");
  return { id: link.id, groupId: link.groupId, tokenKeyId: link.tokenKeyId };
}

/** `liveInviteToken`'s twin for open links (src/routes/v1/invites.ts). */
async function liveLinkToken(
  ctx: Parameters<typeof authRepo.findGroupInviteLinkById>[0],
  link: { id: number; tokenKeyId: string },
): Promise<string> {
  if (isKnownKeyId(link.tokenKeyId)) {
    const derived = groupInviteLinkTokenFor(link.id, link.tokenKeyId);
    if (hashToken(derived) === (await authRepo.groupInviteLinkTokenHash(ctx, link.id))) {
      return shortInviteToken(link.id, derived);
    }
  }
  const token = groupInviteLinkTokenFor(link.id);
  await authRepo.setGroupInviteLinkTokenHash(ctx, link.id, hashToken(token));
  return shortInviteToken(link.id, token);
}

