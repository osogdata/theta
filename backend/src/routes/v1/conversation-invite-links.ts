import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { hashToken } from "../../auth/tokens.ts";
import { isKnownKeyId } from "../../crypto/keys.ts";
import {
  conversationInvitesRepo,
  dmsRepo,
  identityVerificationRepo,
  usersRepo,
  type DataContext,
} from "../../data/index.ts";
import { AUTHENTICATED, defineRoute, PUBLIC, VIEWER_SCOPED } from "../../http/define-route.ts";
import { ok } from "../../http/envelope.ts";
import { Problem } from "../../http/problems.ts";
import { t } from "../../lib/i18n.ts";
import conversationMessages from "../../messages/conversations.ts";
import { conversationInviteLinkUrl } from "../../modules/auth/links.ts";
import {
  conversationInviteLinkTokenFor,
  expandInviteToken,
  placeholderInviteLinkHash,
  shortInviteToken,
} from "../../modules/auth/tokens.ts";
import { canRevokeInviteLink, canUseInviteLink } from "../../modules/dms/capabilities.ts";
import { viewerOf } from "../../modules/dms/serialize.ts";
import {
  buildConversationLinkActivationEmail,
  buildConversationLinkExistingUserEmail,
} from "../../modules/mail/index.ts";
import { refuseReviewAccount } from "../../modules/users/review-account.ts";
import { isHeldBack } from "../../modules/verification/policy.ts";
import {
  ConversationInviteJoinedSchema,
  ConversationInviteLinkSchema,
  CreateConversationInviteLinkBodySchema,
  GroupInviteLinkRegistrationBodySchema,
  InviteLinkSchema,
  PublicConversationInviteLinkSchema,
} from "../../schemas/invites.ts";
import { signUpThroughLink } from "./invite-links.ts";

/**
 * A GROUP CONVERSATION'S INVITE LINK AND QR CODE — OSO-1713
 *
 * `invite-links.ts` is a group's open link; this is the same thing for a
 * group conversation (a DM with several people), and its header's three
 * points hold here unchanged: a signup through the link cannot sign anybody
 * in (`signUpThroughLink`, the same code), the answer to it is `202` and
 * nothing else, and the token never rides on a read (`POST …/link` mints the
 * URL). What is different is what a conversation is:
 *
 * 1. THERE IS NO ADMIN. Whoever may add people may show, make and revoke the
 *    link (`can.inviteLink`, one predicate with the routes), and only in a
 *    GROUP conversation: a 1:1 never has a link, because a forwarded link
 *    must never open two people's private history.
 *
 * 2. THE LINK CARRIES ITS CREATOR'S STANDING. Joining through it runs as an
 *    add by the person who made it, so it works only while they hold an
 *    accepted seat and may write to strangers, and it stops the moment they
 *    leave or are removed. Anybody left can make a new one.
 *
 * 3. A DEAD LINK NEVER SAYS WHY. Revoked, its creator gone, the joiner
 *    removed from the chat, somebody in it having blocked the joiner or the
 *    creator: every one is the same `404`, on the landing read, the signup
 *    and the join, decided in ONE place
 *    (`app_conversation_invite_link_resolve`, drizzle/0179). A reason would
 *    name somebody.
 *
 * 4. THE LANDING READ SHOWS NO ROOM. The chat's name, who invites and a head
 *    count. No messages, no participants.
 */

const IdParams = z.object({ id: z.coerce.number().int().positive() });

/** Not shape-checked, for the reason `invites.ts` gives: a 400 would be a hint. */
const TokenParams = z.object({ token: z.string().min(1).max(512) });

const tokenHashOf = (token: string) =>
  hashToken(expandInviteToken("conversation-invite-link", token));

export async function conversationInviteLinkRoutes(app: FastifyInstance): Promise<void> {
  /* the participants' read */

  defineRoute(app, {
    method: "GET",
    url: "/conversations/:id/invite-link",
    visibility: AUTHENTICATED,
    summary: "Samtalens invitationslink.",
    description:
      "OSO-1713. For whoever `can.inviteLink` (403 otherwise; a " +
      "non-participant gets the conversation's 404). `data` is `null` when " +
      "there is no live link: none was made, it was revoked, or its creator " +
      "has left the conversation, which stops it. No URL and no token in the " +
      "payload: `POST /conversations/{id}/invite-link/link` mints it.",
    schema: { params: IdParams },
    response: { data: ConversationInviteLinkSchema.nullable() },
    handler: async (request) => {
      const viewer = request.requireUser();
      const link = await request.data(async (ctx) => {
        await requireInviteRight(ctx, request.params.id, viewer.id);
        const row = await conversationInvitesRepo.findLiveLink(ctx, request.params.id);
        return row ? serialize(ctx, row) : null;
      });
      return ok(link);
    },
  });

  /* the create, and "Lav nyt link" */

  defineRoute(app, {
    method: "POST",
    url: "/conversations/:id/invite-link",
    // Not on an organisation's vouch (drizzle/0217): it would let in people
    // the vouched person shares no group with, as the join below says.
    vouched: "refused",
    visibility: AUTHENTICATED,
    status: 201,
    summary: "Lav samtalens invitationslink, eller et nyt.",
    description:
      "OSO-1713. At most one live link per conversation. Without a body the " +
      "live link is answered if there is one (a double tap makes one link), " +
      "else one is made. `{replace: true}` is \"Lav nyt link\": the link " +
      "there is stops working and a new one is made, in one step. The new " +
      "link is the caller's and carries THEIR standing: it works while they " +
      "hold an accepted seat. NO `Idempotency-Key`: the conversation is " +
      "locked for the write. The URL is not in the response.",
    // `.nullish()`: the body is optional.
    schema: { params: IdParams, body: CreateConversationInviteLinkBodySchema.nullish() },
    response: { data: ConversationInviteLinkSchema },
    handler: async (request) => {
      const viewer = request.requireUser();
      const conversationId = request.params.id;
      const link = await request.data(async (ctx) => {
        // Before the roster is read, as an add does: two creates wait in line.
        await requireSeat(ctx, conversationId);
        await dmsRepo.lockConversation(ctx, conversationId);
        await requireInviteRight(ctx, conversationId, viewer.id);

        const live = request.body?.replace
          ? null
          : await conversationInvitesRepo.findLiveLink(ctx, conversationId);
        if (live) return serialize(ctx, live);

        // What is there is being replaced, or is dead (its creator left) and
        // only still holds the one-live index.
        await conversationInvitesRepo.revokeLinks(ctx, { conversationId, revokedById: viewer.id });
        const id = await conversationInvitesRepo.createLink(ctx, {
          conversationId,
          createdById: viewer.id,
          placeholderHash: placeholderInviteLinkHash(),
        });
        // The token is a function of the id, so the row has to exist first.
        await conversationInvitesRepo.setLinkTokenHash(
          ctx,
          id,
          hashToken(conversationInviteLinkTokenFor(id)),
        );
        const row = await conversationInvitesRepo.findLiveLink(ctx, conversationId);
        if (!row) throw new Problem("internalError");
        return serialize(ctx, row);
      });
      return ok(link);
    },
  });

  /* the mint */

  defineRoute(app, {
    method: "POST",
    url: "/conversations/:id/invite-link/link",
    visibility: AUTHENTICATED,
    summary: "Hent linkets URL.",
    description:
      "The one place this token leaves the server, for the reason `POST " +
      "/invite-links/{id}/link` gives: a standing way into the conversation " +
      "is never in a document that is listed, cached and logged as a read. " +
      "The link and its QR code are both drawn from `url`. `404` when there " +
      "is no live link.",
    schema: { params: IdParams },
    response: { data: InviteLinkSchema },
    handler: async (request) => {
      const viewer = request.requireUser();
      const url = await request.data(async (ctx) => {
        await requireInviteRight(ctx, request.params.id, viewer.id);
        const link = await conversationInvitesRepo.findLiveLink(ctx, request.params.id);
        if (!link) throw new Problem("notFound");
        return { url: conversationInviteLinkUrl(await liveLinkToken(ctx, link)) };
      });
      return ok(url);
    },
  });

  /* the revoke */

  defineRoute(app, {
    method: "DELETE",
    url: "/conversations/:id/invite-link",
    visibility: AUTHENTICATED,
    summary: "Slå invitationslinket fra.",
    description:
      "204. A stamp, not a delete, and the people the link seated stay " +
      "where they are: revoking closes the door. WIDER than the other link " +
      "routes: any participant whose seat is accepted may, in a group " +
      "conversation (the predicate of `can.removeParticipants`), also when " +
      "the conversation is full or they may not make a link themselves. " +
      "`404` when there is no link to revoke.",
    schema: { params: IdParams },
    response: { noContent: true },
    handler: async (request) => {
      const viewer = request.requireUser();
      await request.data(async (ctx) => {
        await requireInviteRight(ctx, request.params.id, viewer.id, canRevokeInviteLink);
        const revoked = await conversationInvitesRepo.revokeLinks(ctx, {
          conversationId: request.params.id,
          revokedById: viewer.id,
        });
        if (revoked === 0) throw new Problem("notFound");
      });
    },
  });

  /* the token read */

  defineRoute(app, {
    method: "GET",
    url: "/conversation-invite-links/token/:token",
    // The answer depends on who asks: `alreadyParticipant`, and a link that
    // is dead for one viewer and not for another.
    visibility: VIEWER_SCOPED,
    summary: "Se hvilken samtale et invitationslink fører til.",
    description:
      "OSO-1713. Public: following the link before you have an account is " +
      "the feature. The conversation's name (`null` unnamed), who made the " +
      "link (name and avatar), and how many are in it. NO messages and no " +
      "participants. A link that does not work is ONE `404`, whatever the " +
      "reason: unknown, revoked, its creator left the conversation or may " +
      "not write to strangers, or somebody in it has blocked the link's " +
      "creator. NOTHING ABOUT THE CALLER makes it dead: it reads the same " +
      "signed in and signed out, so it cannot tell somebody that they were " +
      "blocked or removed (the join refuses those, as a dead link). " +
      "Somebody already in the conversation gets `alreadyParticipant` and " +
      "its id.",
    schema: { params: TokenParams },
    response: { data: PublicConversationInviteLinkSchema },
    handler: async (request) => {
      const preview = await request.data(async (ctx) => {
        const target = await conversationInvitesRepo.resolveByTokenHash(
          ctx,
          tokenHashOf(request.params.token),
        );
        if (!target) return null;
        const inviter = (await usersRepo.userSummariesByIds(ctx, [target.creatorId])).get(target.creatorId);
        return {
          conversationName: target.name,
          inviter: inviter ? { name: inviter.name ?? "", avatar: inviter.avatar } : null,
          participantCount: target.participantCount,
          alreadyParticipant: target.viewerSeated,
          conversationId: target.viewerSeated ? target.conversationId : null,
        };
      });
      if (!preview) throw new Problem("notFound");
      return ok(preview);
    },
  });

  /* the join */

  defineRoute(app, {
    method: "POST",
    url: "/conversation-invite-links/token/:token/join",
    unverified: "allowed",
    // Not on an organisation's vouch (drizzle/0217): a link's conversation is in no group.
    vouched: "refused",
    visibility: AUTHENTICATED,
    summary: "Gå med i samtalen via invitationslinket.",
    description:
      "OSO-1713. For somebody who already has an account. Seats the caller " +
      "`accepted` (they chose to join, so it is not a request), brought in " +
      "by the link's creator, and writes \"… kom med via invitationslinket\" " +
      "in the thread; nobody is pushed. IDEMPOTENT: somebody already in gets " +
      "the conversation back. Somebody who LEFT may come back this way; " +
      "somebody who was REMOVED may not, and neither may somebody a " +
      "participant has blocked: both get the dead link's `404`, as every " +
      "link that does not work does, never a reason. `422` when the " +
      "conversation is full. An UNVERIFIED caller's join is kept and " +
      "answered `403 joinHeld`; it runs when they are verified " +
      "(`GET /me/verification`'s `heldConversationJoins`).",
    schema: { params: TokenParams },
    response: { data: ConversationInviteJoinedSchema },
    handler: async (request) => {
      const viewer = request.requireUser();
      const tokenHash = tokenHashOf(request.params.token);

      // OSO-1577: kept, not made, and committed before the refusal. A dead
      // link and somebody already in go on to the ordinary path.
      const held = await request.data(async (ctx) => {
        if (!(await isHeldBack(ctx, viewer.id))) return false;
        const target = await conversationInvitesRepo.resolveByTokenHash(ctx, tokenHash);
        if (!target || target.viewerSeated) return false;
        await refuseReviewAccount(ctx, viewer.id);
        await identityVerificationRepo.holdConversationJoin(ctx, {
          userId: viewer.id,
          conversationId: target.conversationId,
          tokenHash,
        });
        return true;
      });
      if (held) throw new Problem("joinHeld");

      // Asks again inside its own transaction: whoever became held back
      // between the two is refused there, never seated.
      return ok(await request.data((ctx) => joinThroughConversationLink(ctx, tokenHash, viewer.id)));
    },
  });

  /* "Fortryd": a kept join, withdrawn */

  defineRoute(app, {
    method: "DELETE",
    url: "/me/verification/held-conversation-joins/:conversationId",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Fortryd en gemt deltagelse i en samtale.",
    description:
      "204. Withdraws the caller's own KEPT join of a group conversation " +
      "(`GET /me/verification`'s `heldConversationJoins`), so being verified " +
      "later seats them nowhere: what `DELETE /groups/{ref}/membership` is " +
      "for a kept group join. Nothing else is touched, and following the " +
      "link again keeps it again. `404` when nothing is kept for that " +
      "conversation.",
    schema: { params: z.object({ conversationId: z.coerce.number().int().positive() }) },
    response: { noContent: true },
    handler: async (request) => {
      const viewer = request.requireUser();
      const gone = await request.data((ctx) =>
        identityVerificationRepo.deleteHeldConversationJoinFor(ctx, viewer.id, request.params.conversationId),
      );
      if (!gone) throw new Problem("notFound");
    },
  });

  /* the signup */

  defineRoute(app, {
    method: "POST",
    url: "/conversation-invite-links/token/:token/registrations",
    unverified: "allowed",
    visibility: PUBLIC,
    status: 202,
    summary: "Opret konto via en samtales invitationslink.",
    description:
      "202 AND AN EMPTY BODY, always, as `POST " +
      "/invite-links/token/{token}/registrations` and by the same code: a " +
      "new address and a taken one are answered alike, and the difference is " +
      "mailed. The account is created INACTIVE and seated nowhere; the join " +
      "is kept, and runs once the address is proven and the person is " +
      "verified. Both mails name the conversation.",
    schema: { params: TokenParams, body: GroupInviteLinkRegistrationBodySchema },
    response: { data: z.null() },
    handler: async (request) => {
      const tokenHash = tokenHashOf(request.params.token);
      await signUpThroughLink(request, expandInviteToken("conversation-invite-link", request.params.token), {
        find: (ctx, hash) => conversationInvitesRepo.resolveByTokenHash(ctx, hash),
        /**
         * NO SEAT, not even a pending one: a seat reads the whole history,
         * and this account is an address nobody has proven. What is kept is
         * the link, to be followed as the person once they can be one.
         */
        created: (ctx, userId, target) =>
          identityVerificationRepo.holdConversationJoin(ctx, {
            userId,
            conversationId: target.conversationId,
            tokenHash,
          }),
        existingUserMail: (target, to) =>
          buildConversationLinkExistingUserEmail({
            to,
            conversationName: target.name,
            url: conversationInviteLinkUrl(request.params.token),
          }),
        activationMail: (target, to, url) =>
          buildConversationLinkActivationEmail({ to, conversationName: target.name, url }),
      });
      return ok(null);
    },
  });
}

/**
 * JOIN THROUGH A CONVERSATION'S LINK, as `userId`, who is the transaction's
 * viewer. A function so that a join kept for somebody unverified runs through
 * exactly this once they are verified (`verification-completion.ts`).
 * `tokenHash` is the hash of the LONG token.
 *
 * Every refusal the database makes is the one dead link (`notFound`); the
 * only one with a sentence is a full conversation, which names nobody.
 *
 * AN UNVERIFIED CALLER IS REFUSED HERE (`joinHeld`), in the transaction that
 * would seat them, so no caller can seat one by forgetting to ask or by
 * asking in an earlier transaction. `allowUnverified` is for the one path
 * that has already settled it: running a KEPT join (`completeHeld`, the
 * activation), where an account not held back is the reason it runs.
 */
export async function joinThroughConversationLink(
  ctx: DataContext,
  tokenHash: string,
  userId: number,
  opts: { allowUnverified?: boolean } = {},
): Promise<z.infer<typeof ConversationInviteJoinedSchema>> {
  if (!opts.allowUnverified && (await isHeldBack(ctx, userId))) {
    // Somebody already in is not joining anything: let them through to "already".
    const target = await conversationInvitesRepo.resolveByTokenHash(ctx, tokenHash);
    if (!target) throw new Problem("notFound");
    if (!target.viewerSeated) throw new Problem("joinHeld");
  }
  const joined = await conversationInvitesRepo.joinThroughLink(ctx, tokenHash);
  if (!joined) throw new Problem("notFound");
  if (joined.outcome === "full") {
    throw new Problem("validationFailed", {
      message: t(conversationMessages).tooManyParticipants(dmsRepo.MAX_PARTICIPANTS),
    });
  }
  if (joined.outcome === "joined") {
    // Thrown after the seat, which rolls back with it: the review account
    // stays among its own groups (`review-account.ts`).
    await refuseReviewAccount(ctx, userId);
    // The room sees it; nobody is pushed. The joiner is seated by now, so
    // the line is theirs to write (`messages_all`).
    await dmsRepo.appendSystemMessage(ctx, joined.conversationId, userId, "joined_via_link");
  }
  return { conversationId: joined.conversationId };
}

async function requireSeat(ctx: DataContext, conversationId: number): Promise<void> {
  if (!(await dmsRepo.viewerParticipation(ctx, conversationId))) throw new Problem("notFound");
}

/**
 * `can.inviteLink`, enforced (or, for the revoke, the wider
 * `canRevokeInviteLink`): a non-participant gets the conversation's 404, a
 * participant who may not gets a 403 (they are reading the conversation, so
 * its existence is no secret from them).
 */
async function requireInviteRight(
  ctx: DataContext,
  conversationId: number,
  viewerId: number,
  may: (viewer: ReturnType<typeof viewerOf>) => boolean = canUseInviteLink,
): Promise<void> {
  await requireSeat(ctx, conversationId);
  const view = await dmsRepo.findConversationV1(ctx, conversationId);
  if (!view) throw new Problem("notFound");
  const viewer = viewerOf(view, viewerId);
  if (may(viewer)) return;
  const m = t(conversationMessages);
  throw new Problem("forbidden", {
    message: viewer.isGroup ? m.inviteLinkNotAllowed : m.inviteLinkOnlyGroups,
  });
}

/** The link plus its creator, through the shared batched identity reader. */
async function serialize(ctx: DataContext, row: conversationInvitesRepo.ConversationInviteLinkRow) {
  const people = await usersRepo.userSummariesByIds(ctx, row.createdById == null ? [] : [row.createdById]);
  return {
    id: row.id,
    conversationId: row.conversationId,
    createdBy: row.createdById == null ? null : (people.get(row.createdById) ?? null),
    createdAt: row.createdAt.toISOString(),
    joinCount: row.joinCount,
  };
}

/** `liveLinkToken` of `invite-links.ts`: re-derive, or re-key a row whose key has left the ring. */
async function liveLinkToken(
  ctx: DataContext,
  link: { id: number; tokenKeyId: string },
): Promise<string> {
  if (isKnownKeyId(link.tokenKeyId)) {
    const derived = conversationInviteLinkTokenFor(link.id, link.tokenKeyId);
    if (hashToken(derived) === (await conversationInvitesRepo.linkTokenHash(ctx, link.id))) {
      return shortInviteToken(link.id, derived);
    }
  }
  const token = conversationInviteLinkTokenFor(link.id);
  await conversationInvitesRepo.setLinkTokenHash(ctx, link.id, hashToken(token));
  return shortInviteToken(link.id, token);
}
