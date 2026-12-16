import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { hashToken } from "../../auth/tokens.ts";
import { isKnownKeyId } from "../../crypto/keys.ts";
import { authRepo, contactsRepo, dmsRepo, groupsRepo, identityVerificationRepo, usersRepo } from "../../data/index.ts";
import { joinParentChain, missingParents } from "../../modules/groups/parent-chain.ts";
import type { DataContext } from "../../data/context.ts";
import {
  cursorFingerprint,
  decodeCursor,
  limitOf,
  pageInfo,
  paginationFields,
} from "../../http/cursor.ts";
import {
  AUTHENTICATED,
  defineRoute,
  groupExists,
  groupVisible,
  PUBLIC,
} from "../../http/define-route.ts";
import { ok, okPage } from "../../http/envelope.ts";
import { requireGroupScope } from "../../http/group-scope.ts";
import {
  once,
  requestFingerprint,
  requireIdempotencyKey,
} from "../../http/idempotency.ts";
import { Problem } from "../../http/problems.ts";
import { currentLocale, withLocale, t, type Locale } from "../../lib/i18n.ts";
import {
  existingUserInviteUrl,
  signupInviteUrl,
} from "../../modules/auth/links.ts";
import {
  copiedInviteToken,
  expandInviteToken,
  inviteTokenFor,
  shortInviteToken,
} from "../../modules/auth/tokens.ts";
import { inviteByEmail } from "../../modules/groups/invite.ts";
import { canAdminister, canInvite } from "../../modules/groups/access.ts";
import { refuseOutsideVouchScope } from "../../modules/organisations/vouch-scope.ts";
import { refuseReviewAccount } from "../../modules/users/review-account.ts";
import { isHeldBack } from "../../modules/verification/policy.ts";
import { loadRelationship } from "../../modules/users/serialize.ts";
import { mediaUrlV1VariantOrNull } from "../../modules/media/sign-url.ts";
import { publicTierSet } from "../../modules/media/tier.ts";
import { SQUARE_VARIANT_2X } from "../../modules/media/variants.ts";
import { groupMentions, groupSummary, renderDescription } from "../../modules/groups/serialize.ts";
import { serializeInvite } from "../../modules/groups/serialize-invite.ts";
import {
  buildExistingUserInviteEmail,
  buildInviteEmail,
  mailedInTx,
  sendEmailInTx,
  type ComposedEmail,
} from "../../modules/mail/index.ts";
import {
  notifyInviteAccepted,
  notifyInviteReceived,
} from "../../modules/notifications/producers.ts";
import {
  CreateInviteBodySchema,
  InviteAcceptedSchema,
  InviteLinkSchema,
  InviteCreatedSchema,
  InviteSchema,
  PublicInviteSchema,
} from "../../schemas/invites.ts";
import groupMessages from "../../messages/groups.ts";
import sharedMessages from "../../messages/shared.ts";

/**
 * INVITATIONS — spec §2.5
 *
 * The token is the capability, and it never rides on a read. `GET
 * /theta/groups/:id/invites` re-derived a live token for every pending
 * invitation and shipped it in the list (A9), so one admin screen handed its
 * reader the credential to accept every outstanding invitation in the group —
 * and every log line, proxy cache and screenshot of that response carried them.
 * Here the list carries no token and no URL, and "copy link" is a POST for
 * exactly one invitation: `POST /invites/{id}/link`.
 *
 * Why three of these routes are `authenticated` and not `group:*`.
 * `/invites/{id}/…` is not group-prefixed, so it cannot declare a group rule —
 * `installRouteGuard` refuses a `group` visibility on a URL with no `:ref`, at
 * BOOT, precisely so a route cannot look guarded and not be. They declare
 * AUTHENTICATED and then do in the handler what the guard would have done: load
 * the invite, load ITS group's access row, and require an admin. A failure is
 * `404` — an invitation an admin may not administer is one they may not know
 * exists, and the id space is walkable.
 *
 * THE TWO TOKEN ROUTES ARE ANONYMOUS BY DESIGN, AND MUST WORK FOR A SECRET
 * GROUP (A10)
 * The whole point of an emailed invitation is that you follow the link before
 * you have an account, and an invitation into a SECRET group has to resolve
 * for somebody RLS is correctly hiding that group from. That is what
 * `app_invite_by_token_hash` (drizzle/0002) is for: keyed on the token hash and
 * nothing else, returning five fields and no privacy level. `410 vs 404` for a
 * SPENT token needs a second, even narrower function
 * (`app_invite_state_by_token_hash`, drizzle/0017) because the first one
 * deliberately answers nothing at all once an invitation is used.
 */

const RefParams = z.object({
  ref: z.string().min(1).meta({ description: "Group id or slug" }),
});

const InviteParams = z.object({
  id: z.coerce.number().int().positive(),
});

/**
 * THE TOKEN IS NOT SHAPE-CHECKED, AND THAT IS THE POINT.
 *
 * A malformed token must be a 404, identical to a well-formed one that names
 * nothing — a 400 would tell a guesser which half they got wrong, and every
 * token that reaches here is a guess or a link. The only bound is a sanity cap
 * so the hash function is not handed a megabyte.
 */
const TokenParams = z.object({
  token: z.string().min(1).max(512),
});

/** One resend per invitation per minute — see the route. */
const RESEND_COOLDOWN_MS = 60_000;
/** Invitations an inviter who is not an admin may send an hour (drizzle/0177). */
const INVITE_LIMIT = 20;
const INVITE_LIMIT_WINDOW_MS = 60 * 60_000;

export async function inviteRoutes(app: FastifyInstance): Promise<void> {
  /* the admin list */

  defineRoute(app, {
    method: "GET",
    url: "/groups/:ref/invites",
    visibility: groupVisible,
    summary: "Gruppens ubesvarede invitationer.",
    description:
      "Group ADMINS only; everyone below gets the same `404` the stats and " +
      "the member export give, byte-identical to a group that does not exist " +
      "(D7). NO TOKEN AND NO URL IN THE PAYLOAD, ever (A9) — the legacy list " +
      "shipped a working credential per row.",
    schema: { params: RefParams, querystring: z.strictObject({ ...paginationFields }) },
    response: { collection: InviteSchema },
    handler: async (request) => {
      const { access } = requireGroupScope(request);
      // The domain's moderator-gated-READ rule: below the gate, 404.
      if (!canAdminister(access)) throw new Problem("notFound");

      const limit = limitOf(request.query);
      const fingerprint = cursorFingerprint("groupInvites", access.groupId);
      const after = request.query.cursor
        ? decodeCursor(request.query.cursor, fingerprint)
        : null;

      const page = await request.data(async (ctx) => {
        const result = await authRepo.listInvitesPage(ctx, access.groupId, {
          limit,
          after,
        });
        // ONE identity query for the page, through the shared batched reader.
        const people = await usersRepo.userSummariesByIds(ctx, [
          ...result.rows.flatMap((row) => (row.userId == null ? [] : [row.userId])),
          ...result.rows.flatMap((row) =>
            row.invitedById == null ? [] : [row.invitedById],
          ),
        ]);
        return {
          rows: result.rows.map((row) =>
            serializeInvite(row, access.groupId, {
              user: row.userId == null ? null : (people.get(row.userId) ?? null),
              invitedBy:
                row.invitedById == null ? null : (people.get(row.invitedById) ?? null),
            }),
          ),
          hasMore: result.hasMore,
          last: result.last,
        };
      });

      return okPage(
        page.rows,
        pageInfo({ limit, hasMore: page.hasMore, fingerprint, last: page.last }),
      );
    },
  });

  /* inviting */

  defineRoute(app, {
    method: "POST",
    url: "/groups/:ref/invites",
    /**
     * EXISTENCE, so a non-admin who can see the group's shell is refused with
     * a 403 rather than being told the group does not exist (§1.5) — a
     * Skjult group's included, since OSO-932 opened its shell by link.
     */
    visibility: groupExists,
    status: 201,
    summary: "Inviter en person ind i gruppen — ved e-mail eller ved navn.",
    description:
      "EXACTLY ONE OF `email` AND `userId`. `userId` names somebody the " +
      "inviter already shares an active group with, or is a contact of " +
      "(OSO-2339) — the same facts `GET /users?messageableBy=me&sharedGroupsOnly=true` " +
      "filters the picker on — and " +
      "anybody else is a `404`, byte-identical to a user id that names " +
      "nobody, so the parameter is not a probe of the user id space. The " +
      "resolved address is NOT echoed back: `Invite.email` is `null` " +
      "whenever `Invite.user` is not (see the schema). " +
      "`Idempotency-Key` REQUIRED (D13 names invitations): a retried form " +
      "submission must not send the invitee two emails, and the replay " +
      "returns the first invitation. ONE response shape — the legacy route " +
      "answered `{success, existing_user, invite}` and the caller had to " +
      "branch on it; `Invite.user` says whether the address already has an " +
      "account. The email is queued by the SAME transaction as the " +
      "invitation, so neither exists without the other.",
    schema: { params: RefParams, body: CreateInviteBodySchema },
    response: { data: InviteCreatedSchema },
    handler: async (request, reply) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const { access } = requireGroupScope(request);
      // drizzle/0177: whoever the group lets invite, not only its admins.
      if (!canInvite(access)) {
        throw new Problem("forbidden", {
          message: t(groupMessages).noRightToInvite,
        });
      }

      /**
       * EXACTLY ONE ARM, REFUSED HERE RATHER THAN BY A SCHEMA REFINEMENT, so
       * the answer is a `422` with a sentence a form can render (§1.1) rather
       * than a body-parse error. Both arms end in the same address, the same
       * row and the same mail — the difference is only how the recipient was
       * named, and `resolveInvitee` is where that difference stops.
       */
      const named = request.body;
      if ((named.email == null) === (named.userId == null)) {
        throw new Problem("validationFailed", {
          message: t(groupMessages).emailOrPerson,
        });
      }

      const key = requireIdempotencyKey(request);
      const requestHash = requestFingerprint(request);

      /**
       * THE COMPOSED EMAIL DOES NOT GO INSIDE `once()`, AND THAT IS
       * DELIBERATE: `once` STORES its work's result in `idempotency_keys.body`
       * so a replay can be served from it, and the message carries the
       * invitation URL — i.e. a live token (A9). Writing that into a second
       * table is exactly the disclosure this whole domain is arranged to
       * avoid. The closure sets it only on the call that actually did the
       * work, which is also the only call that should send.
       */
      let outgoing: ComposedEmail | null = null;

      const created = await request.data(async (ctx) =>
        once(
          ctx,
          { userId: user.id, key, requestHash, status: 201 },
          async () => {
            await refuseReviewAccount(ctx, user.id);
            /**
             * A LIMIT FOR INVITERS WHO ARE NOT ADMINS (drizzle/0177): every
             * member of a public group may now send invitation mail, so an
             * account sends at most INVITE_LIMIT an hour across its groups.
             * Admins keep today's rule. Counted from the rows, as the resend
             * cooldown is: the fact is already in the table.
             */
            if (!canAdminister(access)) {
              const since = new Date(Date.now() - INVITE_LIMIT_WINDOW_MS);
              if ((await authRepo.countInvitesSentSince(ctx, user.id, since)) >= INVITE_LIMIT) {
                throw new Problem("rateLimited", {
                  message: t(groupMessages).tooManyInvitations(INVITE_LIMIT),
                  retryAfter: INVITE_LIMIT_WINDOW_MS / 1000,
                });
              }
            }
            /**
             * THE INVITEE, RESOLVED ONCE, AND THE ADDRESS COMES OUT OF IT.
             * Below this line the two arms are one path: an invitation is an
             * address plus, when the address has an account, that account.
             */
            const { email, existingUser } = await resolveInvitee(ctx, named);

            // The refusals, the row, its token and the `invited` placeholder:
            // shared with the launch page (OSO-1499), which skips instead.
            const invite = await inviteByEmail(ctx, {
              groupId: access.groupId,
              inviterId: user.id,
              email,
              existingUser,
              // Undoing an expulsion stays an admin's decision.
              mayReinviteExpelled: canAdminister(access),
            });
            if (invite.refused) {
              throw new Problem("validationFailed", {
                message: t(groupMessages)[invite.refused],
              });
            }
            const { token } = invite;
            /**
             * OSO-1495 (D9 revised): an invitation into a members-only
             * sub-group is sent to anybody; accepting it also joins the
             * parents it requires. Which ones, so the inviter can be told.
             */
            const alsoJoins = await missingParents(ctx, access.groupId, existingUser?.id ?? null);

            const group = await groupsRepo.findGroupById(ctx, access.groupId);
            const people = await usersRepo.userSummariesByIds(ctx, [
              ...(existingUser ? [existingUser.id] : []),
              user.id,
            ]);

            /**
             * §2.5: A NEW ADDRESS GETS THE SIGNUP MAIL; A KNOWN ONE GETS A
             * NOTIFICATION, plus — when it was invited by address — the mail
             * that says it already has an account (below).
             *
             * The existing-user arm used to send the same "you are invited,
             * create an account" shape a stranger gets, to somebody already
             * signed in to the app it was telling them about (OSO-467). It
             * never gets that mail.
             *
             * INSIDE the transaction, as the mail below now is too, because a
             * notification is a ROW: it belongs to the same commit as the
             * invitation it is about, and an invitation that rolls back must
             * not leave one behind. `once()` therefore makes it idempotent for
             * free — a replay writes no second notification.
             *
             * IT CARRIES THE TOKEN, AND THAT IS NOT THE A9 DISCLOSURE THE
             * COMMENT ABOVE REFUSES. That one is about `idempotency_keys.body`
             * — a cache of the RESPONSE, in a table the invitation domain does
             * not otherwise touch. `notifications.data` is read by the
             * RECIPIENT, who is the person the token is for and who is about
             * to be sent it anyway. See the href arm in
             * `modules/notifications/render.ts` for why the token address and
             * not the group page.
             */
            if (existingUser) {
              /**
               * INVITED BY ADDRESS, THE ACCOUNT ALSO GETS A MAIL — the one
               * that says the address already has a Theta account, so it is
               * not the stranger's "create an account" mail OSO-467 removed.
               * The admin typed an address, so the address is how they expect
               * the invitation to arrive; a bell nobody opens is not a
               * delivery. The notification is then the bell and the push only
               * (`noEmail`), as on the launch page (OSO-1499), so a member
               * whose `groups` preference mails notifications gets ONE mail.
               *
               * INVITED BY PERSON stays notification-only: the inviter picked
               * a name inside the app, from a group they share.
               *
               * NOT TO AN INACTIVE ACCOUNT (staged, imported, an unfinished
               * signup): it may have no password, and a mail telling it to
               * "log in as usual" would strand it.
               */
              const byAddress = named.email != null && existingUser.active;
              await notifyInviteReceived(ctx, {
                groupId: access.groupId,
                inviterId: user.id,
                inviteeId: existingUser.id,
                token,
                noEmail: byAddress,
              });
              // Not mailed to somebody who blocked the inviter (OSO-2231), as
              // the notification is not; the row and the answer stay the same.
              if (byAddress && !(await blockedAnyOf(ctx, existingUser.id, [user.id]))) {
                // The account's own language, else the inviter's — as on the
                // launch page. The account's stored address, not the typed
                // spelling `findUserByEmail` matched case-insensitively.
                outgoing = withLocale(existingUser.locale ?? currentLocale(), () =>
                  buildExistingUserInviteEmail({
                    to: existingUser.email,
                    groupName: group?.name ?? "",
                    url: existingUserInviteUrl(token),
                    alsoJoins: alsoJoins.map((g) => g.name),
                  }),
                );
              }
            } else {
              // No account, so no language of its own: the inviter's, on the
              // theory that somebody inviting in English invites an English
              // speaker. This request's locale.
              outgoing = buildInviteEmail({
                to: email,
                groupName: group?.name ?? "",
                url: signupInviteUrl(token),
                alsoJoins: alsoJoins.map((g) => g.name),
              });
            }

            // In this transaction: the invitation and its mail exist together or not
            // at all. A REPLAY never gets here, so it sends no second copy.
            if (outgoing) await sendEmailInTx(ctx, outgoing, request.log);

            return {
              ...serializeInvite(
              {
                id: invite.id,
                email,
                userId: existingUser?.id ?? null,
                invitedById: user.id,
                createdAt: invite.createdAt,
                updatedAt: invite.createdAt,
              },
              access.groupId,
              {
                user: existingUser ? (people.get(existingUser.id) ?? null) : null,
                invitedBy: people.get(user.id) ?? null,
              },
              ),
              alsoJoins,
            };
          },
        ),
      );

      void reply.header("Location", `/api/v1/invites/${created.result.id}`);
      return ok(created.result, created.replay ? { idempotentReplay: true } : {});
    },
  });

  /* the link */

  defineRoute(app, {
    method: "POST",
    url: "/invites/:id/link",
    visibility: AUTHENTICATED,
    summary: "Hent invitationens link.",
    description:
      "The ONE place a token leaves the server on demand, for ONE " +
      "invitation, when an admin clicks 'copy link'. §2.5 calls this 'once, " +
      "audited' and it is honestly neither: the token is " +
      "a key-ring HMAC of the id (A9), so it is derived rather than stored " +
      "and can be re-derived; there is no audit table in this schema to " +
      "write an access record to. What it buys is that the credential is no " +
      "longer riding on every read of the invitation list. The link is NOT " +
      "the one in the mail (OSO-2228): it opens the same invitation, but a " +
      "signup through it confirms the address by mail first, because the " +
      "admin who copied it could type any address into the form.",
    schema: { params: InviteParams },
    response: { data: InviteLinkSchema },
    handler: async (request) => {
      const link = await request.data(async (ctx) => {
        const invite = await requireAdministrableInvite(ctx, request.params.id);
        const token = copiedInviteToken(invite.id, await liveInviteToken(ctx, invite));
        // Which link depends on whether the address has an account: one goes
        // to the signup form pre-filled by the token, the other to
        // accept/decline.
        return {
          url:
            invite.userId == null
              ? signupInviteUrl(token)
              : existingUserInviteUrl(token),
        };
      });

      return ok(link);
    },
  });

  /* the resend */

  defineRoute(app, {
    method: "POST",
    url: "/invites/:id/resend",
    visibility: AUTHENTICATED,
    status: 202,
    summary: "Send invitationen igen.",
    description:
      "202: the mail is composed here and delivered by the outbox. Rate " +
      "limited to ONE PER INVITATION PER MINUTE, and the limiter is the " +
      "invite's own `updated_at` rather than a counter in Redis — the fact " +
      "is already in the row, it survives a restart and it is the same " +
      "answer on every process. STAFF ARE NOT EXEMPT (a deliberate " +
      "divergence from the plugin's `rate_limit!`): an admin's finger is " +
      "exactly whose finger this protects the invitee from. A breach is " +
      "`429` with `meta.retryAfter`, not a generic error.",
    schema: { params: InviteParams },
    response: { data: z.null() },
    handler: async (request) => {
      // The mail rides the transaction: if `touchInvite` rolls back, the
      // cooldown was never bumped and no resend went out either.
      await request.data((ctx) => mailedInTx(ctx, request.log, async () => {
        const invite = await requireAdministrableInvite(ctx, request.params.id);

        const elapsed = Date.now() - invite.updatedAt.getTime();
        if (elapsed < RESEND_COOLDOWN_MS) {
          throw new Problem("rateLimited", {
            message: t(groupMessages).invitationJustSent,
            retryAfter: Math.ceil((RESEND_COOLDOWN_MS - elapsed) / 1000),
          });
        }

        const group = await groupsRepo.findGroupById(ctx, invite.groupId);
        const token = await liveInviteToken(ctx, invite);
        await authRepo.touchInvite(ctx, invite.id);

        /**
         * THE SAME SPLIT THE CREATE ROUTE MAKES, for the same reason: sending
         * an existing user the stranger's mail a second time would undo
         * OSO-467 on the one path somebody reaches for when the first attempt
         * was missed. An account gets a SECOND notification AND the
         * already-have-an-account mail, whichever way it was first invited:
         * "send it again" is an admin asking for the inbox.
         *
         * THE ACTOR IS THE ORIGINAL INVITER, not whoever pressed resend. The
         * sentence is "{X} har inviteret dig til {G}", and the invitation is
         * still X's — a second admin nudging it along did not issue it. A row
         * whose inviter has since been deleted (`ON DELETE SET NULL`) has no
         * actor to name, so it gets the mail alone rather than a notification
         * that says nobody invited you.
         */
        const alsoJoins = await missingParents(ctx, invite.groupId, invite.userId);
        if (invite.userId != null) {
          const invitee = await usersRepo.findUserById(ctx, invite.userId);
          // An inactive account gets no "log in as usual" mail (see the
          // create route); with an inviter to name, the notification alone.
          const active = invitee?.active === true;
          // Nor to somebody who blocked the inviter or whoever resends it
          // (OSO-2231). The 202 is the same, so neither learns it.
          const blocked = await blockedAnyOf(ctx, invite.userId, [invite.invitedById, ctx.viewer.id]);
          const mails = active && !blocked;
          // The bell and the push, and the mail below is the one mail (see
          // the create route). `noEmail` follows the account, not the block:
          // blocked, there is no mail at all, not the notification's instead.
          // The chokepoint drops the row itself when the inviter is blocked.
          if (invite.invitedById != null) {
            await notifyInviteReceived(ctx, {
              groupId: invite.groupId,
              inviterId: invite.invitedById,
              inviteeId: invite.userId,
              token,
              noEmail: active,
            });
            if (!mails) return null;
          }
          if (blocked) return null;
          return withLocale(invitee?.locale ?? currentLocale(), () =>
            buildExistingUserInviteEmail({
              to: invite.email,
              groupName: group?.name ?? "",
              url: existingUserInviteUrl(token),
              alsoJoins: alsoJoins.map((g) => g.name),
            }),
          );
        }

        // No account: the language of whoever resends it, as when it was sent.
        return buildInviteEmail({
          to: invite.email,
          groupName: group?.name ?? "",
          url: signupInviteUrl(token),
          alsoJoins: alsoJoins.map((g) => g.name),
        });
      }));
      return ok(null);
    },
  });

  /* the revoke */

  defineRoute(app, {
    method: "DELETE",
    url: "/invites/:id",
    visibility: AUTHENTICATED,
    summary: "Slet invitationen.",
    description:
      "204. The `invited` MEMBERSHIP ROW the invitation created goes with " +
      "it — otherwise the invitee keeps a row that `can.join` reads and a " +
      "group they can neither enter nor apply to. NOT `declined_at`: a " +
      "decline is a statement by the invitee, and recording one they never " +
      "made would put words in their mouth.",
    schema: { params: InviteParams },
    response: { noContent: true },
    handler: async (request) => {
      await request.data(async (ctx) => {
        const invite = await requireAdministrableInvite(ctx, request.params.id);
        if (invite.userId != null) {
          await authRepo.deleteInvitedMembership(ctx, invite.userId, invite.groupId);
        }
        const removed = await authRepo.deleteInvite(ctx, invite.id);
        if (!removed) throw new Problem("notFound");
      });
    },
  });

  /* the token */

  defineRoute(app, {
    method: "GET",
    url: "/invites/token/:token",
    /**
     * PUBLIC, and it has to be: you follow the link before you have an
     * account. The token is the credential — see the file header — and this
     * is the one read in the surface that resolves a SECRET group for
     * somebody who cannot see it (A10).
     */
    visibility: PUBLIC,
    summary: "Se hvad en invitation gælder, før du opretter konto.",
    description:
      "The group's name, slug and description (as HTML) and the address it was sent " +
      "to — nothing else, and nothing about the group's privacy or size. A SPENT " +
      "invitation is `410` and an unknown token is `404`: telling them apart " +
      "needs `app_invite_state_by_token_hash` (drizzle/0017), which returns " +
      "three timestamps and NO group columns, so a spent token buys its " +
      "holder the sentence 'already used' and not one byte about the group. " +
      "The one exception (OSO-1211): a signed-in ACTIVE MEMBER of the group " +
      "who is its invitee or admin gets `200` with `alreadyMember: true`, " +
      "so a link followed again leads back into the group.",
    schema: { params: TokenParams },
    response: { data: PublicInviteSchema },
    handler: async (request) => {
      const tokenHash = hashToken(expandInviteToken("invite-token", request.params.token));

      const invite = await request.data(async (ctx) => {
        const live = await authRepo.findPendingInviteByTokenHash(ctx, tokenHash);
        if (live) {
          // The group's picture and who sent it, as the open link's page has them.
          const preview = await authRepo.invitePreviewByTokenHash(ctx, tokenHash);
          const coverId = preview?.coverImageId ?? null;
          const [people, publicCovers] = await Promise.all([
            usersRepo.userSummariesByIds(ctx, live.invitedById == null ? [] : [live.invitedById]),
            // The cover's tier is the shell rule's (see `coverIsPublic` in groups.ts).
            publicTierSet(ctx, [coverId]),
          ]);
          const sender = live.invitedById == null ? undefined : people.get(live.invitedById);
          return {
            groupName: live.groupName,
            groupSlug: live.groupSlug,
            groupDescriptionHtml: await descriptionHtmlOf(ctx, live.groupId),
            groupCoverImageUrl: mediaUrlV1VariantOrNull(
              coverId,
              SQUARE_VARIANT_2X,
              coverId != null && publicCovers.has(coverId),
            ),
            inviter: sender ? { name: sender.name ?? "", avatar: sender.avatar } : null,
            /**
             * `null` WHEN THE INVITATION NAMES AN ACCOUNT, the same rule
             * `Invite.email` carries — and this is the road that makes the
             * other one worth anything: an admin can mint the link
             * (`POST /invites/{id}/link`) and read it here, so a redaction
             * only on the admin list would be a redaction in name. The signup
             * flow is the sole reader of this field and it is reached only by
             * an invitation with no account behind it.
             */
            email: live.userId == null ? live.email : null,
            isExistingUser: live.userId != null,
            createdAt: live.createdAt.toISOString(),
            declinedAt: null,
            alreadyMember: false,
            alsoJoins: await missingParents(ctx, live.groupId, request.optionalUser()?.id ?? null),
          };
        }
        /**
         * SPENT, BUT YOU ARE IN THE GROUP (OSO-1211): the invitee who joined
         * and taps the same link again gets the group back, so the page can
         * send them into it. Only to a signed-in active member whom RLS lets
         * read the row (see the repo function); everybody else falls through
         * to the 410 that says nothing about the group.
         */
        const viewer = request.optionalUser();
        const mine = viewer
          ? await authRepo.findSpentInviteGroupForMember(ctx, tokenHash, viewer.id)
          : null;
        if (mine) {
          return {
            groupName: mine.groupName,
            groupSlug: String(mine.groupId),
            groupDescriptionHtml: await descriptionHtmlOf(ctx, mine.groupId),
            groupCoverImageUrl: null,
            inviter: null,
            email: null,
            isExistingUser: true,
            createdAt: mine.createdAt.toISOString(),
            declinedAt: mine.declinedAt?.toISOString() ?? null,
            alreadyMember: true,
            alsoJoins: [],
          };
        }
        await refuseSpentOrUnknown(ctx, tokenHash);
        // `refuseSpentOrUnknown` always throws.
        throw new Problem("notFound");
      });

      return ok(invite);
    },
  });

  /* the accept */

  defineRoute(app, {
    method: "POST",
    url: "/invites/token/:token/accept",
    unverified: "allowed",
    // The invitation's group decides, below (drizzle/0217).
    vouched: "handler",
    /**
     * AUTHENTICATED, so signing out gives `401` — explicitly, per §2.5. The
     * legacy route answered 403 (the `/theta/*` shape's own rule) and
     * `app/invitationer/[token]/page.tsx` guesses at it to decide whether to
     * redirect to /login.
     */
    visibility: AUTHENTICATED,
    summary: "Accepter invitationen.",
    description:
      "Only the invited ADDRESS may accept: `403`, and it is the one place a " +
      "403 is right on a token path — the caller is signed in as somebody " +
      "else and telling them so is not a disclosure, since they already hold " +
      "the link. Answers with the GROUP, so the client routes straight into " +
      "it. An invitation does NOT undo a ban.",
    schema: { params: TokenParams },
    response: { data: InviteAcceptedSchema },
    handler: async (request) => {
      const viewer = request.optionalUser();
      if (!viewer) throw new Problem("unauthenticated");
      const tokenHash = hashToken(expandInviteToken("invite-token", request.params.token));

      /**
       * OSO-1577: an unverified person's acceptance is KEPT, not made
       * (committed before the refusal, which would roll it back). A dead
       * invitation and one for another address go on to the ordinary path,
       * which answers them as it does.
       */
      const held = await request.data(async (ctx) => {
        // An account an organisation vouches for joins only the groups it runs (drizzle/0217).
        if (request.authVerification === "organisation") {
          const invite = await authRepo.findPendingInviteByTokenHash(ctx, tokenHash);
          if (invite) await refuseOutsideVouchScope(request, ctx, "group", [invite.groupId]);
        }
        if (!(await isHeldBack(ctx, viewer.id))) return false;
        const invite = await authRepo.findPendingInviteByTokenHash(ctx, tokenHash);
        if (!invite || viewer.email.trim().toLowerCase() !== invite.email.trim().toLowerCase()) return false;
        // Already in, or removed from the group: nothing to keep. The ordinary
        // path answers both as it does (the invitation taken, or its 403).
        const existing = await authRepo.findMembership(ctx, viewer.id, invite.groupId);
        if (existing?.status === "active" || existing?.status === "banned" || existing?.status === "expelled") {
          return false;
        }
        await refuseReviewAccount(ctx, viewer.id);
        await identityVerificationRepo.holdJoin(ctx, {
          userId: viewer.id,
          groupId: invite.groupId,
          kind: "invite",
          tokenHash,
        });
        return true;
      });
      if (held) throw new Problem("joinHeld");

      const result = await request.data((ctx) => acceptInvite(ctx, tokenHash, viewer));

      return ok(result);
    },
  });

  /* the decline */

  defineRoute(app, {
    method: "POST",
    url: "/invites/token/:token/decline",
    unverified: "allowed",
    /**
     * PUBLIC — §2.5 gives this to anon/user, and the legacy route required a
     * signed-in viewer whose address matched.
     *
     * THIS IS A REAL BEHAVIOUR CHANGE AND IT IS WORTH STATING PLAINLY:
     * anybody holding the link — a forwarded email, a shared screenshot — can
     * permanently decline the invitation. It follows the token-is-the-
     * capability model the rest of this file is built on (the same link
     * ACCEPTS, for the addressee), and declining destroys nothing an admin
     * cannot redo with one click.
     */
    visibility: PUBLIC,
    summary: "Afvis invitationen.",
    description:
      "Writes `declined_at` and NEVER `accepted_at` (quirk A3: the plugin " +
      "called `invite.accept!` on the decline path, so every refusal was " +
      "recorded as an acceptance and the two outcomes were indistinguishable " +
      "afterwards). The `invited` membership row goes too. Answers the same " +
      "public shape as the read, with the decline recorded on it.",
    schema: { params: TokenParams },
    response: { data: PublicInviteSchema },
    handler: async (request) => {
      const tokenHash = hashToken(expandInviteToken("invite-token", request.params.token));

      const declined = await request.data(async (ctx) => {
        /**
         * ONE statement, through the token-keyed capability
         * (`app_decline_invite_by_token_hash`, drizzle/0017). It stamps
         * `declined_at` AND removes the placeholder `invited` membership —
         * which an anonymous caller cannot do through `memberships_delete`,
         * correctly, so the alternative was leaving a stale row behind on
         * every signed-out decline. The migration carries the argument.
         */
        const invite = await authRepo.declineInviteByTokenHash(ctx, tokenHash);
        if (!invite) {
          await refuseSpentOrUnknown(ctx, tokenHash);
          throw new Problem("notFound");
        }

        return {
          groupName: invite.groupName,
          groupSlug: invite.groupSlug,
          groupDescriptionHtml: await descriptionHtmlOf(ctx, invite.groupId),
          // Spent now: the page that declined already has the picture and sender.
          groupCoverImageUrl: null,
          inviter: null,
          // Same rule as the read above: an invitation that names an account
          // does not disclose the address.
          email: invite.userId == null ? invite.email : null,
          isExistingUser: invite.userId != null,
          createdAt: invite.createdAt.toISOString(),
          declinedAt: invite.declinedAt.toISOString(),
          alreadyMember: false,
          alsoJoins: [],
        };
      });

      return ok(declined);
    },
  });
}

// Shared

/**
 * ACCEPT AN E-MAIL INVITATION, as `viewer`, who is the transaction's viewer.
 * A function since OSO-1577 so that an acceptance kept for an unverified
 * person runs through exactly this once they are verified
 * (`verification-completion.ts`). `tokenHash` is the hash of the LONG token.
 */
export async function acceptInvite(
  ctx: DataContext,
  tokenHash: string,
  viewer: { id: number; email: string },
): Promise<z.infer<typeof InviteAcceptedSchema>> {
  const invite = await authRepo.findPendingInviteByTokenHash(ctx, tokenHash);
  if (!invite) {
    await refuseSpentOrUnknown(ctx, tokenHash);
    throw new Problem("notFound");
  }
  if (viewer.email.trim().toLowerCase() !== invite.email.trim().toLowerCase()) {
    throw new Problem("forbidden", {
      message: t(groupMessages).invitationForOtherEmail,
    });
  }
  await refuseReviewAccount(ctx, viewer.id);

  // OSO-1495 (D9 revised): an invitation into a members-only sub-group
  // first joins the parents it requires, root first, so the parent
  // guard admits the sub-group row below.
  // A double tap or a retry waits here, then finds the membership.
  await groupsRepo.lockMembershipJoin(ctx, invite.groupId, viewer.id);
  const alsoJoined = await joinParentChain(ctx, {
    groupId: invite.groupId,
    subGroupName: invite.groupName,
    userId: viewer.id,
    invitedById: invite.invitedById,
  });

  const flipped = await authRepo.activateInvitedMembership(
    ctx,
    viewer.id,
    invite.groupId,
  );
  if (!flipped) {
    /**
     * No `invited` row: an invitation to an address that had no account
     * when it was sent, and now does. The INVITATION is still the
     * authority, so it grants membership rather than failing — this is
     * the path a signup-through-invite takes.
     */
    const existing = await authRepo.findMembership(
      ctx,
      viewer.id,
      invite.groupId,
    );
    if (!existing) {
      await authRepo.createMembership(ctx, {
        userId: viewer.id,
        groupId: invite.groupId,
        status: "active",
        role: "member",
        joinedAt: new Date(),
      });
    } else if (existing.status !== "active") {
      if (existing.status === "banned" || existing.status === "expelled") {
        throw new Problem("forbidden", {
          message: t(sharedMessages).noAccessToGroup,
        });
      }
      await authRepo.activateMembership(ctx, viewer.id, invite.groupId);
    }
  }

  await authRepo.setInviteAccepted(ctx, invite.id, viewer.id);
  await notifyInviteAccepted(ctx, {
    groupId: invite.groupId,
    inviterId: invite.invitedById,
    accepterId: viewer.id,
  });

  return {
    group: groupSummary({ id: invite.groupId, name: invite.groupName }),
    alsoJoined,
  };
}

/**
 * Who is being invited, from whichever of the two fields the caller sent.
 *
 * THE `userId` ARM IS THE PRIVACY-BEARING ONE, AND IT IS ONE PREDICATE
 * `loadRelationship(...).sharesGroup` is the SAME fact as the
 * `?messageableBy=me&sharedGroupsOnly=true` filter behind the picker this arm exists to serve —
 * `dmsRepo.sharedGroupsFor` filtered by `groupVisible`. (It no longer decides
 * `can.message` on its own: OSO-1341 opened 1:1s to strangers, and OSO-1576 the plain picker, but the invite picker
 * stays scoped to shared groups, and so does this arm.) Re-deriving it here with a second query is how
 * the two come to disagree, and a scope that is wider on the WRITE than on the
 * search that feeds it is a hole even when every client is well behaved.
 *
 * It is false for the viewer themself, so "invite yourself" needs no separate
 * arm. (An anonymous caller never reaches this: the route throws
 * `unauthenticated` first, and since OSO-695 `loadRelationship` itself
 * refuses a context with no viewer.)
 *
 * EVERY REFUSAL IS `404`, the same one an id that names nobody gets: a `403`
 * on somebody you do not share a group with would confirm that the account
 * exists, and ids are sequential and walkable. DS13 rides along — a
 * deactivated or STAGED account is refused too. A staged row cannot share an
 * active membership with anybody in the first place, but it is checked
 * explicitly rather than left to follow from that, because "the placeholder
 * has no active membership" is a property of the invite flow and not a rule
 * anybody stated here.
 */
async function resolveInvitee(
  ctx: DataContext,
  named: { email?: string | undefined; userId?: number | undefined },
): Promise<{
  email: string;
  existingUser: { id: number; email: string; active: boolean; locale: Locale | null } | null;
}> {
  if (named.userId == null) {
    // The address arm, unchanged: you either know somebody's address or you
    // do not, and knowing it has always been enough to invite them.
    const email = named.email!;
    return { email, existingUser: await authRepo.findUserByEmail(ctx, email) };
  }

  const rel = await loadRelationship(ctx, named.userId);
  // OSO-2339 (D9): or a contact, as the picker's `sharedGroupsOnly` now finds them.
  if (!rel.sharesGroup && !(await contactsRepo.areContacts(ctx, rel.viewerId, named.userId))) {
    throw new Problem("notFound");
  }

  // DS13's pair, reported by `findUserProfileById` rather than filtered by it,
  // so the refusal is this route's and not a repository's silence.
  const state = await usersRepo.findUserProfileById(ctx, named.userId);
  if (!state || !state.active || state.staged) throw new Problem("notFound");

  const target = await usersRepo.findUserById(ctx, named.userId);
  if (!target) throw new Problem("notFound");

  return { email: target.email.trim().toLowerCase(), existingUser: target };
}


/**
 * The invite, if the viewer administers ITS group. Otherwise the 404 that an
 * invitation they may not administer deserves.
 *
 * This is what the group visibility guard would have done, done in the handler
 * because the URL has no `:ref` to hang it on. 404 rather than 403 throughout:
 * invite ids are sequential and walkable, and a 403 on somebody else's would
 * confirm that an invitation with that id exists.
 */
/**
 * The link for a pending invite, under the key its row was hashed with — so a
 * rotation does not change a link that is already in somebody's inbox. If that
 * key has since left the ring — or the row does not match it — the old link
 * is dead anyway: re-key the row
 * under the active key and hand out the new one.
 */
async function liveInviteToken(
  ctx: DataContext,
  invite: { id: number; tokenKeyId: string },
): Promise<string> {
  // The key id alone is not proof: the row may have been hashed under a
  // different key that had the same id (a key regenerated in place, a cutover
  // run with another ring). Only a derived token whose hash IS the row's is
  // handed out; anything else is re-keyed.
  if (isKnownKeyId(invite.tokenKeyId)) {
    const derived = inviteTokenFor(invite.id, invite.tokenKeyId);
    if (hashToken(derived) === (await authRepo.inviteTokenHash(ctx, invite.id))) {
      return shortInviteToken(invite.id, derived);
    }
  }
  const token = inviteTokenFor(invite.id);
  await authRepo.setInviteTokenHash(ctx, invite.id, hashToken(token));
  return shortInviteToken(invite.id, token);
}

/** `PublicInvite.groupDescriptionHtml` (OSO-1233): the description as the group's page draws it. */
async function descriptionHtmlOf(ctx: DataContext, groupId: number): Promise<string | null> {
  const description = await groupsRepo.findGroupDescription(ctx, groupId);
  return renderDescription(description, await groupMentions(ctx, [{ description }])).descriptionHtml;
}

async function requireAdministrableInvite(
  ctx: DataContext,
  inviteId: number,
): Promise<authRepo.InviteDetail> {
  const invite = await authRepo.findInviteById(ctx, inviteId);
  if (!invite) throw new Problem("notFound");
  const access = await groupsRepo.loadGroupAccess(ctx, invite.groupId);
  if (!access || !canAdminister(access)) throw new Problem("notFound");
  return invite;
}

/**
 * `410` for a SPENT invitation, `404` for one that never existed — §1.5.
 *
 * Consulted only when the live lookup found nothing, so the happy path costs
 * nothing. It reads the second SECURITY DEFINER function, which returns no
 * group columns at all: the answer to a spent token is a status code and a
 * sentence, never a fact about the group.
 */
async function refuseSpentOrUnknown(
  ctx: DataContext,
  tokenHash: string,
): Promise<never> {
  const state = await authRepo.findInviteStateByTokenHash(ctx, tokenHash);
  if (state && (state.acceptedAt != null || state.declinedAt != null)) {
    throw new Problem("gone", {
      message: t(groupMessages).invitationUsed,
    });
  }
  throw new Problem("notFound");
}

/**
 * Has `inviteeId` blocked any of `actorIds`? Then no invitation MAIL reaches
 * them, as no notification does (`withoutBlocked`, OSO-2231).
 */
async function blockedAnyOf(
  ctx: DataContext,
  inviteeId: number,
  actorIds: (number | null | undefined)[],
): Promise<boolean> {
  for (const actorId of new Set(actorIds)) {
    if (actorId != null && (await dmsRepo.blockedByIds(ctx, actorId, [inviteeId])).length > 0) return true;
  }
  return false;
}
