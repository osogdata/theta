import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { holdUntilFloor } from "../../auth/password.ts";
import { chargeAuthAttempt } from "../../auth/rate-limit.ts";
import { startSession } from "../../auth/session.ts";
import { hashLoginCode, hashToken, loginCodeMatches } from "../../auth/tokens.ts";
import { authRepo, groupCreationRepo, groupsRepo, identityVerificationRepo, usersRepo } from "../../data/index.ts";
import type { DataContext } from "../../data/context.ts";
import type { GroupCreationRequest } from "../../data/group-creation.ts";
import { defineRoute, PUBLIC } from "../../http/define-route.ts";
import { once, optionalIdempotencyKey, requestFingerprint } from "../../http/idempotency.ts";
import { ok } from "../../http/envelope.ts";
import { Problem } from "../../http/problems.ts";
import { t } from "../../lib/i18n.ts";
import authMessages from "../../messages/auth.ts";
import groupMessages from "../../messages/groups.ts";
import { groupCreationConfirmUrl } from "../../modules/auth/links.ts";
import { groupInviteLinkTokenFor, mintEmailToken, placeholderInviteLinkHash } from "../../modules/auth/tokens.ts";
import {
  buildGroupCreationConfirmEmail,
  GROUP_CREATION_TTL_DAYS,
  LOGIN_CODE_TTL_MINUTES,
  sendEmailInTx,
} from "../../modules/mail/index.ts";
import { refuseReviewAccount } from "../../modules/users/review-account.ts";
import { activateOrHoldLinkJoins } from "../../modules/verification/held.ts";
import { isHeldBack } from "../../modules/verification/policy.ts";
import { LoginLinkRedeemBodySchema } from "../../schemas/auth.ts";
import {
  GroupCreatedSchema,
  GroupCreationCodeBodySchema,
  GroupCreationRequestBodySchema,
  GroupCreationPreviewSchema,
  GroupCreationSessionSchema,
} from "../../schemas/group-creation.ts";
import { CODE_TRIES, CODE_WINDOW_MS, CODE_WRONG_PER_DAY, mintLoginCode } from "./login-codes.ts";
import { tellInviterOfActivation } from "./registrations.ts";
import { authenticatedSession } from "./sessions.ts";

/**
 * THE LAUNCH PAGE, `/opret-faellesskab` (OSO-1499, reworked by OSO-1554).
 *
 * One short form: the creator, and the group's name, description and
 * visibility. Nobody is invited from here: the group is made with its open
 * invite link, and the creator lands on its share view (`/grupper/<slug>/
 * inviter`, OSO-1555) to pass the link on themselves.
 *
 *   anonymous   NOTHING is created but one mail to the creator, and the
 *               answer is the same empty 202, at the same floor, whatever
 *               the address. The mail carries a 6-digit CODE, typed back
 *               into the page (`/redeem-code`), and the LINK, for another
 *               device, whose page has a BUTTON that spends it (`/redeem`):
 *               mail scanners follow links. Spending either spends both.
 *   signed in   no mail and no stored request: the group is created at once.
 *
 * NO ACCOUNT IS MADE AT THE SUBMIT. The request row holds the address and the
 * name, so nothing needs a user id before the proof, and the submit does the
 * same work for every address. The proof creates the account (active, no
 * password: it signs in by mail), activates a never-activated one, or signs an
 * existing one in.
 *
 * THE CODE HAS LOGIN CODES' RULES (OSO-866, `login-codes.ts`), because it
 * signs an existing account in just as a login code does: hashed at rest, 15
 * minutes, only the address's newest request takes one, five wrong guesses
 * spend it, ten wrong a day per address and the address takes no more, and
 * every refusal is the same 401. It is checked by ADDRESS before any account
 * is looked at, so no answer says whether one exists.
 *
 * Accepted trade-off (spec): for an existing account the link is a sign-in
 * link that lives 7 days, not a login code's 15 minutes. Single-use, to the
 * mailbox a password reset goes to.
 */

type LaunchPrivacy = "secret_group" | "private_group" | "public_group";

interface Plan {
  groupName: string;
  groupDescription: string | null;
  privacyLevel: LaunchPrivacy;
}

/** What the share view needs to find the new group. */
interface CreatedGroup {
  id: number;
  slug: string;
  name: string;
}

/** The table holds only what the form allowed: Skjult, Privat or Offentlig (OSO-1515). */
function launchPrivacy(level: string): LaunchPrivacy {
  return level === "private_group" || level === "public_group" ? level : "secret_group";
}

function planOf(found: { groupName: string; groupDescription?: string | null | undefined; privacyLevel: string }): Plan {
  return {
    groupName: found.groupName,
    groupDescription: found.groupDescription || null,
    privacyLevel: launchPrivacy(found.privacyLevel),
  };
}

/** Where both redeems and the signed-in submit send the creator: the share view (OSO-1555). */
const shareViewPath = (group: CreatedGroup) => `/grupper/${group.slug}/inviter`;

/**
 * CREATE THE GROUP, as the creator, with its OPEN INVITE LINK: the share view
 * hands that link over, so a new group never lands there without one. Shared
 * by the signed-in submit and both redeems; all reach it with the creator as
 * the request's viewer, which RLS needs to create a group.
 *
 * `idempotency`: the signed-in submit's `Idempotency-Key`, when sent (the
 * generated client sends one on every POST): a retried submit must not make a
 * second group. The replay answers the first group.
 */
async function createLaunchGroup(
  request: FastifyRequest,
  creatorId: number,
  plan: Plan,
  idempotency: { key: string; requestHash: string } | null = null,
): Promise<CreatedGroup> {
  return request.data(async (ctx) => {
    const work = () => makeGroup(ctx, creatorId, plan);
    if (!idempotency) return work();
    return (await once(ctx, { userId: creatorId, ...idempotency, status: 202 }, work)).result;
  });
}

/**
 * OSO-1577: verification is mandatory and the creator is not verified. The
 * group is KEPT (`held_group_creations`) and made, as them, once they are:
 * `makeLaunchGroup`, run by `verification-completion.ts`. True when it was
 * kept; the caller then answers `403 groupCreationHeld`, after this commits.
 */
async function holdLaunchGroup(request: FastifyRequest, creatorId: number, plan: Plan): Promise<boolean> {
  return request.data(async (ctx) => {
    if (!(await isHeldBack(ctx, creatorId))) return false;
    await refuseReviewAccount(ctx, creatorId);
    await identityVerificationRepo.holdGroupCreation(ctx, { userId: creatorId, ...plan });
    return true;
  });
}

/** The launch page's group, for a creation that was kept (OSO-1577). */
export function makeLaunchGroup(
  ctx: DataContext,
  creatorId: number,
  held: { groupName: string; groupDescription: string | null; privacyLevel: string },
): Promise<CreatedGroup> {
  return makeGroup(ctx, creatorId, planOf(held));
}

async function makeGroup(ctx: DataContext, creatorId: number, plan: Plan): Promise<CreatedGroup> {
  await refuseReviewAccount(ctx, creatorId);
  const groupId = await groupsRepo.createGroup(
    ctx,
    {
      name: plan.groupName,
      description: plan.groupDescription,
      privacyLevel: plan.privacyLevel,
      // As the normal create: a non-public group always requires approval, a
      // public one is open (OSO-1515).
      requiresApproval: plan.privacyLevel !== "public_group",
      applicationQuestions: [],
      coverImageId: null,
      parentId: null,
      moderationMode: "flag_mode",
      hiddenTabs: [],
      allowAnonymousPosts: false,
      baseLocation: null,
    },
    creatorId,
  );
  // `POST /groups/{ref}/invite-link`'s two statements: the token is derived
  // from the row's id, so the row comes first with a placeholder hash.
  const link = await authRepo.createGroupInviteLink(ctx, {
    groupId,
    createdById: creatorId,
    placeholderHash: placeholderInviteLinkHash(),
  });
  if (link) await authRepo.setGroupInviteLinkTokenHash(ctx, link.id, hashToken(groupInviteLinkTokenFor(link.id)));
  return { id: groupId, slug: String(groupId), name: plan.groupName };
}

/**
 * THE PROOF IS IN: sign the request's creator in. A new address gets its
 * account now, named as the form was; a never-activated one is activated and
 * named only if it has no name; an active one is only signed in. A deleted
 * account still holds its address: nothing to sign in, `null`.
 */
async function signInCreator(
  ctx: DataContext,
  request: FastifyRequest,
  reply: FastifyReply,
  found: GroupCreationRequest,
) {
  const name = { firstName: found.creatorFirstName, lastName: found.creatorLastName };
  let account = await authRepo.findUserByEmail(ctx, found.creatorEmail);
  let firstActivation = false;
  if (!account) {
    const created = await authRepo.createUserIfEmailFree(ctx, {
      ...name,
      email: found.creatorEmail,
      passwordHash: null,
      active: true,
    });
    if (created) {
      await authRepo.ensureProfile(ctx, created.id);
      firstActivation = true;
    }
    account = await authRepo.findUserByEmail(ctx, found.creatorEmail);
    if (!account) return null;
  } else if (!account.active) {
    firstActivation = await authRepo.activateUser(ctx, account.id);
    await authRepo.ensureProfile(ctx, account.id);
    // What an earlier open-link signup of this address left waiting.
    // OSO-1577: kept as held joins instead, while the person is unverified.
    await activateOrHoldLinkJoins(ctx, account.id, { parents: false });
    if (firstActivation) await authRepo.setUserNameIfUnnamed(ctx, account.id, name);
  }

  const user = await usersRepo.findUserById(ctx, account.id);
  if (!user) return null;
  await usersRepo.touchLastSeen(ctx, user.id);
  // Throws, and rolls all of it back, for an account that may not hold a session.
  // The repeat after the second factor carries the full session's stamp (see below).
  const started = await startSession(ctx, reply, request, user.id, { carryTwoStep: true });
  /**
   * A TWO-STEP ACCOUNT, SIGNED IN AS PENDING (OSO-2223): the mail proved one
   * factor, so nothing is created on it. The request is given back in this
   * same transaction, and the same link or code works again once this
   * session has passed the second factor; that repeat comes with the now
   * full session, whose stamp the new session inherits (`startSession`).
   */
  if (started.twoStepRequired && found.confirmedAt) {
    await groupCreationRepo.unspendRequest(ctx, found.id, found.confirmedAt);
  }
  return { started, user, firstActivation, found };
}

/**
 * After the sign-in committed: the session's answer, then the group.
 *
 * TWO TRANSACTIONS, because creating the group needs the viewer the first one
 * signed in. If the second fails (a review account, a deadlock, a lost
 * connection), nothing was created: the request is given back so the button
 * or the code works again, and the error goes on as it was.
 */
async function finishRedeem(request: FastifyRequest, minted: NonNullable<Awaited<ReturnType<typeof signInCreator>>>) {
  // Pending (see `signInCreator`): the cookie on this reply is the pending
  // session; the client asks for the second factor and sends this again.
  if (minted.started.twoStepRequired) throw new Problem("twoStepRequired");
  const session = await authenticatedSession(request, minted.started, minted.user);
  if (minted.firstActivation) {
    await tellInviterOfActivation(request, minted.user.id);
    // OSO-1353: invitations sent to this address before it had an account.
    await request.data((ctx) => authRepo.claimEmailInvites(ctx, minted.user.id));
  }
  /**
   * OSO-1577: the creator is signed in (the cookie is on this reply) and the
   * group is kept until they are verified. The request stays spent: the
   * creation no longer hangs on the mail.
   */
  if (await holdLaunchGroup(request, minted.user.id, planOf(minted.found))) {
    throw new Problem("groupCreationHeld");
  }
  let group: CreatedGroup;
  try {
    group = await createLaunchGroup(request, minted.user.id, planOf(minted.found));
  } catch (error) {
    try {
      const { id, confirmedAt } = minted.found;
      // Its own stamp, as the spend returned it: see `unspendRequest`.
      if (confirmedAt) await request.data((ctx) => groupCreationRepo.unspendRequest(ctx, id, confirmedAt));
    } catch (unspend) {
      request.log.error({ err: unspend }, "could not give a group creation request back");
    }
    throw error;
  }
  return { ...session, group, redirect: shareViewPath(group) };
}

/**
 * SPEND THE ADDRESS'S CODE, if `code` is it: login codes' three limits (see
 * the header), the per-process one being the caller's rate limit. Answers the
 * spent request, or null for no live code, a capped address or a wrong code,
 * and a wrong code is COUNTED, so the caller must let the transaction commit
 * on null: return, never throw.
 */
async function spendCode(ctx: DataContext, email: string, code: string): Promise<GroupCreationRequest | null> {
  // Locked FIRST, so concurrent guesses queue on the row.
  const live = await groupCreationRepo.lockNewestCodeRequest(ctx, email);
  if (!live?.codeHash || !live.codeExpiresAt || live.codeExpiresAt.getTime() <= Date.now()) return null;
  const since = new Date(Date.now() - CODE_WINDOW_MS);
  if ((await groupCreationRepo.wrongCodesSince(ctx, email, since)) >= CODE_WRONG_PER_DAY) return null;
  // Spaces dropped: the mail sets the code with letter spacing.
  if (!loginCodeMatches(code.replace(/\s+/g, ""), live.codeHash)) {
    await groupCreationRepo.recordWrongCode(ctx, live.id, CODE_TRIES);
    return null;
  }
  return groupCreationRepo.spendRequestById(ctx, live.id);
}

export async function groupCreationRequestRoutes(app: FastifyInstance): Promise<void> {
  defineRoute(app, {
    method: "POST",
    url: "/group-creation-requests",
    unverified: "allowed",
    // Making a group needs MitID or Theta, not an organisation's vouch (drizzle/0217).
    vouched: "refused",
    visibility: PUBLIC,
    status: 202,
    summary: "Opret et fællesskab fra lanceringssiden.",
    description:
      "The launch page, `/opret-faellesskab` (OSO-1499, OSO-1554). ANONYMOUS: " +
      "`firstName`, `lastName` and `email` are required; the request is stored and the creator is " +
      "mailed a 6-digit code for `POST /group-creation-requests/redeem-code` " +
      "and a link to `/opret-faellesskab/bekraeft/<token>`, spent by " +
      "`POST /group-creation-requests/redeem`. Nothing else is created, and " +
      "the answer is 202 with `data: null` for EVERY address, at the same " +
      "floor. Sending it again makes the earlier codes from the address stop " +
      "working, and the earlier link for the same group name. SIGNED IN: " +
      "the name and `email` are ignored; the group is created at once with " +
      "its open invite link, and the answer is 202 with `data: {group}`; an " +
      "`Idempotency-Key` is honoured there, so a retry makes no second group. " +
      "`public_group` is open (no approval step). Rate limited per origin " +
      "(200 an hour: a venue is one address) and per creator address (5 an hour).",
    schema: { body: GroupCreationRequestBodySchema },
    response: { data: GroupCreatedSchema.nullable() },
    handler: async (request) => {
      const body = request.body;
      const viewer = request.optionalUser();

      if (viewer) {
        chargeAuthAttempt(request, "groupCreation", viewer.email);
        if (await holdLaunchGroup(request, viewer.id, planOf(body))) throw new Problem("groupCreationHeld");
        const key = optionalIdempotencyKey(request);
        const group = await createLaunchGroup(
          request,
          viewer.id,
          planOf(body),
          key ? { key, requestHash: requestFingerprint(request) } : null,
        );
        return ok({ group });
      }

      const firstName = body.firstName ?? "";
      const lastName = body.lastName ?? "";
      const email = body.email;
      if (firstName === "" || lastName === "" || email == null) {
        const missing = (path: string, message: string) => ({ path, code: "validationFailed" as const, message });
        throw new Problem("validationFailed", {
          fields: [
            ...(firstName === "" ? [missing("firstName", t(authMessages).enterFirstName)] : []),
            ...(lastName === "" ? [missing("lastName", t(authMessages).enterLastName)] : []),
            ...(email == null ? [missing("email", t(groupMessages).enterYourEmail)] : []),
          ],
        });
      }
      chargeAuthAttempt(request, "groupCreation", email);

      // The floor, as on the event sign-up: every outcome, a failure included.
      const startedAt = process.hrtime.bigint();
      try {
        const plan = planOf(body);
        const token = mintEmailToken();
        const code = mintLoginCode();
        await request.data(async (ctx) => {
          await groupCreationRepo.supersedeRequests(ctx, email, plan.groupName);
          await groupCreationRepo.createRequest(ctx, {
            creatorFirstName: firstName,
            creatorLastName: lastName,
            creatorEmail: email,
            ...plan,
            tokenHash: hashToken(token),
            codeHash: hashLoginCode(code),
            codeExpiresAt: new Date(Date.now() + LOGIN_CODE_TTL_MINUTES * 60_000),
            expiresAt: new Date(Date.now() + GROUP_CREATION_TTL_DAYS * 86_400_000),
          });
          // With the request it confirms: both or neither.
          await sendEmailInTx(
            ctx,
            buildGroupCreationConfirmEmail({
              to: email,
              url: groupCreationConfirmUrl(token),
              code,
              groupName: plan.groupName,
            }),
            request.log,
          );
        });
      } finally {
        await holdUntilFloor(startedAt);
      }
      return ok(null);
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/group-creation-requests/preview",
    unverified: "allowed",
    // Making a group needs MitID or Theta, not an organisation's vouch (drizzle/0217).
    vouched: "refused",
    visibility: PUBLIC,
    summary: "Vis hvad bekræftelseslinket vil oprette.",
    description:
      "The group the launch page's confirm link (OSO-1502) will make, WITHOUT " +
      "spending it: its name, description and visibility, for the page the " +
      "mail's button opens, which shows it above \"Opret gruppen\". Only to " +
      "the token's holder, the creator's own inbox. The token is in the BODY, " +
      "as on `/redeem`, so no access log holds a link that signs somebody in. " +
      "An unknown, spent or expired token is `410`.",
    schema: { body: LoginLinkRedeemBodySchema },
    response: { data: GroupCreationPreviewSchema },
    handler: async (request) => {
      const { token } = request.body;
      const attempt = chargeAuthAttempt(request, "groupCreationConfirm", token);
      const found = await request.data((ctx) => groupCreationRepo.findLiveRequest(ctx, hashToken(token)));
      if (!found) throw new Problem("gone", { message: t(groupMessages).groupCreationLinkInvalid });
      attempt.succeeded();
      return ok(planOf(found));
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/group-creation-requests/redeem",
    unverified: "allowed",
    // Making a group needs MitID or Theta, not an organisation's vouch (drizzle/0217).
    vouched: "refused",
    visibility: PUBLIC,
    summary: "Bekræft oprettelsen fra mailen, og log ind.",
    description:
      "Spends the token the launch page mailed (OSO-1499) and signs its " +
      "address in: a new address gets an ACTIVE account with no password " +
      "(it signs in by mail), a never-activated one is activated, an " +
      "existing one is signed in. Then the group is created with its open " +
      "invite link, as the signed-in submit does; the answer carries the " +
      "session, the `group`, and `redirect`, its share view " +
      "`/grupper/<slug>/inviter`. The token is in the BODY and the page sends " +
      "it only on a press. An unknown, spent or expired token is the same `410`. " +
      "An account with two-step is signed in as PENDING and answered `403 " +
      "twoStepRequired` (the cookie is on the reply): nothing is created and " +
      "the token is not spent; send it again once `POST /two-step/verify` has passed.",
    schema: { body: LoginLinkRedeemBodySchema },
    response: { data: GroupCreationSessionSchema },
    handler: async (request, reply) => {
      const { token } = request.body;
      const attempt = chargeAuthAttempt(request, "groupCreationConfirm", token);

      const minted = await request.data(async (ctx) => {
        const found = await groupCreationRepo.spendRequest(ctx, hashToken(token));
        return found && signInCreator(ctx, request, reply, found);
      });

      if (!minted) throw new Problem("gone", { message: t(groupMessages).groupCreationLinkInvalid });
      attempt.succeeded();
      return ok(await finishRedeem(request, minted));
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/group-creation-requests/redeem-code",
    unverified: "allowed",
    // Making a group needs MitID or Theta, not an organisation's vouch (drizzle/0217).
    vouched: "refused",
    visibility: PUBLIC,
    summary: "Opret gruppen med koden fra mailen, og log ind.",
    description:
      "The launch page's code (OSO-1554), typed back into the page with the " +
      "address it was sent to. Checked against the address's NEWEST request " +
      "only; does what `/redeem` does and answers the same. EVERY refusal is " +
      "the same 401 `invalidCredentials`: no request, an expired or spent " +
      "code, a wrong code, too many wrong codes today. Five wrong guesses " +
      "spend a code (the link still works); ten in 24 hours refuse codes for " +
      "the address until the window rolls. No account is looked at before " +
      "the code matches, so the answer never says whether one exists. A " +
      "two-step account: `403 twoStepRequired` as on `/redeem`, the code kept.",
    schema: { body: GroupCreationCodeBodySchema },
    response: { data: GroupCreationSessionSchema },
    handler: async (request, reply) => {
      const { email, code } = request.body;
      const attempt = chargeAuthAttempt(request, "groupCreationConfirm", email);

      const minted = await request.data(async (ctx) => {
        // RETURNED, NOT THROWN: a wrong code's count has to commit.
        const found = await spendCode(ctx, email, code);
        return found && signInCreator(ctx, request, reply, found);
      });

      if (!minted) throw new Problem("invalidCredentials", { message: t(groupMessages).groupCreationCodeInvalid });
      attempt.succeeded();
      return ok(await finishRedeem(request, minted));
    },
  });
}
