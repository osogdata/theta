import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { hashToken } from "../../auth/tokens.ts";
import { isKnownKeyId } from "../../crypto/keys.ts";
import { contactsRepo, notificationsRepo, personalInvitesRepo, usersRepo, type DataContext } from "../../data/index.ts";
import { syncBadge } from "../../modules/notifications/badge-sync.ts";
import { AUTHENTICATED, defineRoute, PUBLIC } from "../../http/define-route.ts";
import { ok } from "../../http/envelope.ts";
import { Problem } from "../../http/problems.ts";
import { t } from "../../lib/i18n.ts";
import { personalInviteLinkUrl } from "../../modules/auth/links.ts";
import {
  expandInviteToken,
  personalInviteLinkTokenFor,
  placeholderInviteLinkHash,
  shortInviteToken,
} from "../../modules/auth/tokens.ts";
import { groupSummary } from "../../modules/groups/serialize.ts";
import { buildGroupLinkActivationEmail, buildGroupLinkExistingUserEmail } from "../../modules/mail/index.ts";
import { SQUARE_VARIANT_2X } from "../../modules/media/variants.ts";
import { mediaUrlV1VariantOrNull } from "../../modules/media/sign-url.ts";
import { publicTierSet } from "../../modules/media/tier.ts";
import {
  CreatePersonalInviteLinkBodySchema,
  GroupInviteLinkRegistrationBodySchema,
  InviteLinkSchema,
  PersonalInviteLinkSchema,
  PublicPersonalInviteLinkSchema,
  UpdatePersonalInviteLinkBodySchema,
} from "../../schemas/invites.ts";
import { ContactLinkSchema } from "../../schemas/contacts.ts";
import documentMessages from "../../messages/documents.ts";
import userMessages from "../../messages/users.ts";
import groupMessages from "../../messages/groups.ts";
import { signUpThroughLink } from "./invite-links.ts";

/**
 * PERSONAL INVITATION LINKS — OSO-454, spec 2026-10-09 §3.
 *
 * A member's own link onto Theta. `invite-links.ts` is the group's link, and
 * this file borrows the two things that make that one safe rather than
 * re-deriving them: the derived token (re-mintable, hashed at rest, revoked by
 * a stamp) and the whole signup — `signUpThroughLink`, which answers `202` for
 * every outcome, creates the account INACTIVE with no password and lets the
 * activation mail be the proof of the address. Read that file's header.
 *
 * What is different, and why:
 *
 * 1. IT GRANTS NOTHING. The recommended groups are a suggestion: the newcomer
 *    joins a public one or applies to a closed or Skjult one through the
 *    ordinary `PUT /groups/{ref}/membership`. So the signup writes no
 *    membership at all — only who invited them (`users.invited_by_id`,
 *    `invite_link_id`) — and activation flips nothing but the account.
 *
 * 2. THE CREATOR IS ON THE PAGE, SO THE READ IS NARROW ABOUT THEM: a name and a
 *    face (`Inviter`), not even an id. Everything else on it is a group's shell.
 *
 * 3. THE LINK DIES WITH ITS CREATOR'S RIGHT TO INVITE. Deactivated, "Kan
 *    invitere" switched off on /admin, or an account that can no longer sign
 *    in: all of it is inside `app_personal_invite_link_by_token_hash`
 *    (drizzle/0087), the one lookup every token route below performs.
 *
 * The creator's routes live under `/me/` because the links are nobody else's:
 * there is no reading, sharing or deactivating another member's link, and a
 * link that is not yours is the same `404` as one that does not exist.
 */

const LinkParams = z.object({ id: z.coerce.number().int().positive() });
/** Not shape-checked, for the reason `invites.ts` gives: a 400 would be a hint. */
const TokenParams = z.object({ token: z.string().min(1).max(512) });

export async function personalInviteLinkRoutes(app: FastifyInstance): Promise<void> {
  /* the creator's side */

  defineRoute(app, {
    method: "GET",
    url: "/me/invite-links",
    visibility: AUTHENTICATED,
    summary: "Mine invitationslinks til Theta.",
    description:
      "The viewer's LIVE personal links, newest first — a deactivated one is " +
      "gone from the list. NO URL AND NO TOKEN (A9): ask " +
      "`POST /me/invite-links/{id}/link`. `signupCount` counts activated " +
      "accounts, not submitted forms.",
    response: { data: z.array(PersonalInviteLinkSchema) },
    handler: async (request) => {
      const viewer = request.optionalUser();
      if (!viewer) throw new Problem("unauthenticated");
      const rows = await request.data((ctx) => personalInvitesRepo.listMyLinks(ctx, viewer.id));
      return ok(rows.map(serializeLink));
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/me/invite-links",
    visibility: AUTHENTICATED,
    status: 201,
    summary: "Lav et invitationslink til Theta.",
    description:
      "Every member may, as many as they like (spec §3.2), unless a Theta " +
      "admin has switched their \"Kan invitere\" off — then `403`. `groupIds` " +
      "are the groups it recommends, changeable later with PATCH: each must be a group " +
      "the viewer is an ACTIVE member of, Skjult ones included, or the whole " +
      "request is `422` on `groupIds`. Recommending grants nothing. `message` " +
      "is shown to whoever opens the link; `label` to nobody else. The URL " +
      "is NOT in this response; ask `POST /me/invite-links/{id}/link`.",
    schema: { body: CreatePersonalInviteLinkBodySchema },
    response: { data: PersonalInviteLinkSchema },
    handler: async (request) => {
      const viewer = request.optionalUser();
      if (!viewer) throw new Problem("unauthenticated");
      const groupIds = [...new Set(request.body.groupIds)];
      const label = request.body.label || null;
      const message = request.body.message || null;

      const link = await request.data(async (ctx) => {
        await requireCanInvite(ctx, viewer.id);
        await requireRecommendable(ctx, viewer.id, groupIds);
        return serializeLink(
          await createLink(ctx, viewer.id, { label, message, groupIds, notifySignups: request.body.notifySignups }),
        );
      });

      return ok(link);
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/me/invite-links/:id/link",
    visibility: AUTHENTICATED,
    summary: "Hent linkets URL.",
    description:
      "The one place a personal link's token leaves the server — " +
      "`POST /invite-links/{id}/link`'s twin, for the same reason: it is " +
      "re-derivable, and a standing credential belongs in no read. `404` for " +
      "a link that is not the viewer's or is deactivated; `403` while the " +
      "viewer may not invite (the link would not work).",
    schema: { params: LinkParams },
    response: { data: InviteLinkSchema },
    handler: async (request) => {
      const viewer = request.optionalUser();
      if (!viewer) throw new Problem("unauthenticated");
      const url = await request.data(async (ctx) => {
        const link = await personalInvitesRepo.findOwnLiveLink(ctx, viewer.id, request.params.id);
        if (!link) throw new Problem("notFound");
        await requireCanInvite(ctx, viewer.id);
        return { url: personalInviteLinkUrl(await liveToken(ctx, link)) };
      });
      return ok(url);
    },
  });

  defineRoute(app, {
    method: "PATCH",
    url: "/me/invite-links/:id",
    visibility: AUTHENTICATED,
    summary: "Ret et link.",
    description:
      "Changes the fields it is given and leaves the rest: `label`, `message` " +
      "(blank removes either), `groupIds` (the same rule as on POST, or `422`) " +
      "and `notifySignups`. Answers the updated link. Switching " +
      "`notifySignups` alone is allowed whatever \"Kan invitere\" says, like " +
      "`DELETE`: turning notifications off on a link you already have is no " +
      "use of the right to invite, and it must not be a reason to be stuck " +
      "with them. Any other change is `403` while the viewer may not invite. " +
      "A link that is not the viewer's, or is deactivated, is `404`.",
    schema: { params: LinkParams, body: UpdatePersonalInviteLinkBodySchema },
    response: { data: PersonalInviteLinkSchema },
    handler: async (request) => {
      const viewer = request.optionalUser();
      if (!viewer) throw new Problem("unauthenticated");
      const { label, message, groupIds, notifySignups } = request.body;
      const changes: personalInvitesRepo.LinkChanges = {
        ...(label !== undefined && { label: label || null }),
        ...(message !== undefined && { message: message || null }),
        ...(groupIds !== undefined && { groupIds: [...new Set(groupIds)] }),
        ...(notifySignups !== undefined && { notifySignups }),
      };
      // Nothing to change is a mistake, not a no-op the database would refuse.
      if (Object.keys(changes).length === 0) {
        throw new Problem("validationFailed", { message: t(documentMessages).nothingToChange });
      }
      const link = await request.data(async (ctx) => {
        // The 404 before the 403 and the 422: a link that is not yours says nothing more.
        if (!(await personalInvitesRepo.findOwnLiveLink(ctx, viewer.id, request.params.id))) {
          throw new Problem("notFound");
        }
        if (label !== undefined || message !== undefined || changes.groupIds) {
          await requireCanInvite(ctx, viewer.id);
        }
        if (changes.groupIds) await requireRecommendable(ctx, viewer.id, changes.groupIds);
        const changed = await personalInvitesRepo.updateLink(ctx, viewer.id, request.params.id, changes);
        if (!changed) throw new Problem("notFound");
        const row = (await personalInvitesRepo.listMyLinks(ctx, viewer.id)).find(
          (r) => r.id === changed.id,
        );
        if (!row) throw new Problem("internalError");
        return serializeLink(row);
      });
      return ok(link);
    },
  });

  defineRoute(app, {
    method: "DELETE",
    url: "/me/invite-links/:id",
    visibility: AUTHENTICATED,
    summary: "Deaktivér linket.",
    description:
      "204. A STAMP, NOT A DELETE: the row is what the accounts it brought in " +
      "point at, and they keep their accounts — deactivating closes the door, " +
      "nothing else. Allowed whatever \"Kan invitere\" says. A link that is not " +
      "the viewer's, or is already deactivated, is `404`.",
    schema: { params: LinkParams },
    response: { noContent: true },
    handler: async (request) => {
      const viewer = request.optionalUser();
      if (!viewer) throw new Problem("unauthenticated");
      await request.data(async (ctx) => {
        if (!(await personalInvitesRepo.revokeLink(ctx, viewer.id, request.params.id))) {
          throw new Problem("notFound");
        }
      });
    },
  });

  /* Kontakter's link (OSO-2339, D3) */

  defineRoute(app, {
    method: "POST",
    url: "/me/contact-link",
    visibility: AUTHENTICATED,
    summary: "Mit link til Kontakter.",
    description:
      "The caller's NEWEST LIVE personal link and its URL, the one Kontakter " +
      "shows. Every personal link makes contacts (D3), so this is one of the " +
      "links `/me/invite-links` lists, not a kind of its own. With none, a " +
      "default one is made first (no label, no message, no groups), so it is " +
      "a POST: a read makes nothing (§1.6), and a URL leaves the server only " +
      "from one (A9). `403` while the caller may not invite.",
    response: { data: ContactLinkSchema },
    handler: async (request) => {
      const viewer = request.optionalUser();
      if (!viewer) throw new Problem("unauthenticated");
      return ok(
        await request.data(async (ctx) => {
          await requireCanInvite(ctx, viewer.id);
          const newest = (await personalInvitesRepo.listMyLinks(ctx, viewer.id))[0];
          const row = newest ?? (await createLink(ctx, viewer.id, DEFAULT_CONTACT_LINK));
          return { link: serializeLink(row), url: await linkUrl(ctx, viewer.id, row.id) };
        }),
      );
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/me/contact-link/replace",
    visibility: AUTHENTICATED,
    summary: "Udskift linket.",
    description:
      "Deactivates the link `POST /me/contact-link` answers and makes a new " +
      "one with the same label, message, groups (those it may still " +
      "recommend) and `notifySignups`; answers the new one. Whoever holds the " +
      "old URL holds a dead link. `403` while the caller may not invite.",
    response: { data: ContactLinkSchema },
    handler: async (request) => {
      const viewer = request.optionalUser();
      if (!viewer) throw new Problem("unauthenticated");
      return ok(
        await request.data(async (ctx) => {
          await requireCanInvite(ctx, viewer.id);
          const old = (await personalInvitesRepo.listMyLinks(ctx, viewer.id))[0];
          let fields = DEFAULT_CONTACT_LINK;
          if (old) {
            await personalInvitesRepo.revokeLink(ctx, viewer.id, old.id);
            const ids = old.groups.map((g) => g.id);
            const membersOnly = new Set(await personalInvitesRepo.membersOnlyGroupIds(ctx, ids));
            const mine = new Set(await personalInvitesRepo.activeGroupIdsOf(ctx, viewer.id, ids));
            fields = {
              label: old.label,
              message: old.message,
              groupIds: ids.filter((id) => mine.has(id) && !membersOnly.has(id)),
              notifySignups: old.notifySignups,
            };
          }
          const row = await createLink(ctx, viewer.id, fields);
          return { link: serializeLink(row), url: await linkUrl(ctx, viewer.id, row.id) };
        }),
      );
    },
  });

  /* the holder's side */

  defineRoute(app, {
    method: "GET",
    url: "/personal-invite-links/token/:token",
    /**
     * PUBLIC, like the group link's read: following it before you have an
     * account is the feature. Signed in, it answers the same document — the
     * page then offers Bliv medlem / Ansøg per group, and nothing is recorded.
     */
    visibility: PUBLIC,
    summary: "Se hvem der inviterer, og hvilke grupper de anbefaler.",
    description:
      "The inviter's name and avatar — no id, nothing else about them — their " +
      "personal message, if any, and the recommended groups' shells: name, cover, privacy level. A group " +
      "deleted since, or one the inviter has left, is left out. A " +
      "deactivated link, one whose creator may no longer invite, and one " +
      "that never existed are the SAME `404`.",
    schema: { params: TokenParams },
    response: { data: PublicPersonalInviteLinkSchema },
    handler: async (request) => {
      const preview = await request.data(async (ctx) => {
        const hash = hashToken(expandInviteToken("personal-invite-link", request.params.token));
        const target = await personalInvitesRepo.findLiveLinkByTokenHash(ctx, hash);
        if (!target) return null;
        const [shown, message, contactState] = await Promise.all([
          linkPreview(ctx, target.linkId, target.creatorId),
          personalInvitesRepo.messageByTokenHash(ctx, hash),
          linkContactState(ctx, target.creatorId),
        ]);
        return { ...shown, message, contactState };
      });
      if (!preview?.inviter) throw new Problem("notFound");
      return ok({
        inviter: preview.inviter,
        message: preview.message,
        groups: preview.groups,
        contactState: preview.contactState,
      });
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/personal-invite-links/token/:token/registrations",
    unverified: "allowed",
    visibility: PUBLIC,
    status: 202,
    summary: "Opret konto via et personligt invitationslink.",
    description:
      "`POST /invite-links/token/{token}/registrations`, through a personal " +
      "link: 202 AND AN EMPTY BODY for a new address and a taken one alike, " +
      "the same rate limit, no password taken. The account is created " +
      "INACTIVE and in NO group, remembering who invited it; the activation " +
      "mail sets the password, and only then is the inviter notified. A dead " +
      "link is `404`.",
    schema: { params: TokenParams, body: GroupInviteLinkRegistrationBodySchema },
    response: { data: z.null() },
    handler: async (request) => {
      await signUpThroughLink(request, expandInviteToken("personal-invite-link", request.params.token), {
        find: async (ctx, hash) => {
          const target = await personalInvitesRepo.findLiveLinkByTokenHash(ctx, hash);
          if (!target) return null;
          const inviter = (await usersRepo.userSummariesByIds(ctx, [target.creatorId])).get(
            target.creatorId,
          );
          return inviter ? { ...target, inviterName: inviter.name ?? "" } : null;
        },
        newUser: (target) => ({ invitedById: target.creatorId, inviteLinkId: target.linkId }),
        existingUserMail: (target, to) =>
          buildGroupLinkExistingUserEmail({
            to,
            inviterName: target.inviterName,
            url: personalInviteLinkUrl(request.params.token),
          }),
        activationMail: (target, to, url) =>
          buildGroupLinkActivationEmail({ to, inviterName: target.inviterName, url }),
      });
      return ok(null);
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/personal-invite-links/token/:token/contact",
    visibility: AUTHENTICATED,
    summary: "Bliv kontakt med den, der har delt linket.",
    description:
      "Kontakter (OSO-2339, D4): \"Accepter\" on a personal link's page, " +
      "signed in. THE TOKEN IS THE CREATOR'S CONSENT, so the two become " +
      "contacts at once: no request, and nobody is told. 204, and also when " +
      "they already were, or when either has blocked the other (then nothing " +
      "is made: the page offered nothing, and this says nothing either). " +
      "\"Afvis\" has no route: it records nothing. Your own link is `422`; a " +
      "dead one the same `404` as its read.",
    schema: { params: TokenParams },
    response: { noContent: true },
    handler: async (request) => {
      const viewer = request.optionalUser();
      if (!viewer) throw new Problem("unauthenticated");
      const read = await request.data(async (ctx) => {
        const hash = hashToken(expandInviteToken("personal-invite-link", request.params.token));
        const target = await personalInvitesRepo.findLiveLinkByTokenHash(ctx, hash);
        if (!target) throw new Problem("notFound");
        if (target.creatorId === viewer.id) {
          throw new Problem("validationFailed", { message: t(userMessages).cannotContactSelf });
        }
        await contactsRepo.lockPair(ctx, viewer.id, target.creatorId);
        if (!(await contactsRepo.makeContact(ctx, viewer.id, target.creatorId, "link"))) return 0;
        // Their waiting request, if any, is answered too: read its bell rows.
        return (await notificationsRepo.markContactRequestNotificationsRead(ctx, target.creatorId)).length;
      });
      // After commit, so the phones' badge (and Android's tray) follow the read.
      if (read > 0) await syncBadge(viewer.id);
    },
  });
}

/**
 * What a personal link's page offers the person opening it (D4): nothing to
 * an anonymous opener, nor where either has blocked the other.
 */
async function linkContactState(
  ctx: DataContext,
  creatorId: number,
): Promise<"none" | "contact" | "own" | null> {
  const viewer = ctx.viewer.id;
  if (viewer == null) return null;
  if (viewer === creatorId) return "own";
  if (await contactsRepo.blockedEitherWay(ctx, viewer, creatorId)) return null;
  return (await contactsRepo.areContacts(ctx, viewer, creatorId)) ? "contact" : "none";
}

/** Kontakter's default link (D3): nothing on it but the person. */
const DEFAULT_CONTACT_LINK: LinkFields = { label: null, message: null, groupIds: [], notifySignups: true };

interface LinkFields {
  label: string | null;
  message: string | null;
  groupIds: number[];
  notifySignups: boolean;
}

/** Make a live link of the caller's: the row first, then its derived token's hash. */
async function createLink(
  ctx: DataContext,
  creatorId: number,
  fields: LinkFields,
): Promise<personalInvitesRepo.MyInviteLinkRow> {
  const created = await personalInvitesRepo.createLink(ctx, {
    createdById: creatorId,
    ...fields,
    placeholderHash: placeholderInviteLinkHash(),
  });
  // The token is a function of the id, so the row has to exist first.
  await personalInvitesRepo.setTokenHash(ctx, created.id, hashToken(personalInviteLinkTokenFor(created.id)));
  const row = (await personalInvitesRepo.listMyLinks(ctx, creatorId)).find((r) => r.id === created.id);
  if (!row) throw new Problem("internalError");
  return row;
}

// Shared

/**
 * Who invited, and the groups the link recommends NOW, as a holder may see
 * them. Shared with the welcome screen (OSO-974), which shows a newcomer the
 * link they came through.
 */
export async function linkPreview(ctx: DataContext, linkId: number, creatorId: number) {
  const [people, groups] = await Promise.all([
    usersRepo.userSummariesByIds(ctx, [creatorId]),
    personalInvitesRepo.recommendedGroups(ctx, linkId),
  ]);
  const creator = people.get(creatorId);
  /**
   * The cover's tier is the shell rule's, decided by `publicTierSet` — never
   * restated from `privacyLevel` (see `coverIsPublic` in groups.ts).
   */
  const publicCovers = await publicTierSet(ctx, groups.map((g) => g.coverImageId));
  return {
    inviter: creator ? { name: creator.name ?? "", avatar: creator.avatar } : null,
    groups: groups.map((g) => ({
      ...groupSummary(g),
      privacyLevel: g.privacyLevel,
      // The cover's square (OSO-1429): both clients draw it as a 40 px tile.
      coverImageUrl: mediaUrlV1VariantOrNull(
        g.coverImageId,
        SQUARE_VARIANT_2X,
        g.coverImageId != null && publicCovers.has(g.coverImageId),
      ),
    })),
  };
}

function serializeLink(row: personalInvitesRepo.MyInviteLinkRow) {
  return {
    id: row.id,
    label: row.label,
    message: row.message,
    groups: row.groups.map(groupSummary),
    signupCount: row.signupCount,
    notifySignups: row.notifySignups,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * The groups a link may recommend: the creator's own ACTIVE ones, Skjult
 * included, never a members-only sub-group. Otherwise `422` on `groupIds`.
 */
async function requireRecommendable(ctx: DataContext, userId: number, groupIds: number[]): Promise<void> {
  const mine = new Set(await personalInvitesRepo.activeGroupIdsOf(ctx, userId, groupIds));
  if (groupIds.some((id) => !mine.has(id))) {
    throw new Problem("validationFailed", {
      fields: [{ path: "groupIds", code: "validationFailed", message: t(groupMessages).recommendOwnGroupsOnly }],
    });
  }
  // OSO-1452 (D9): the newcomer could never join a members-only
  // sub-group, so it is not recommended to them.
  if ((await personalInvitesRepo.membersOnlyGroupIds(ctx, groupIds)).length > 0) {
    throw new Problem("validationFailed", {
      fields: [{ path: "groupIds", code: "validationFailed", message: t(groupMessages).personalLinkMembersOnly }],
    });
  }
}

/** The kill switch, as a refusal the client can show. */
async function requireCanInvite(ctx: DataContext, userId: number): Promise<void> {
  const me = await personalInvitesRepo.invitationOf(ctx, userId);
  if (!me?.canInvite) {
    throw new Problem("forbidden", { message: t(groupMessages).cannotInvite });
  }
}

/** A live link of the caller's, as the URL to share. */
async function linkUrl(ctx: DataContext, creatorId: number, linkId: number): Promise<string> {
  const link = await personalInvitesRepo.findOwnLiveLink(ctx, creatorId, linkId);
  if (!link) throw new Problem("internalError");
  return personalInviteLinkUrl(await liveToken(ctx, link));
}

/** `liveLinkToken`'s twin (invite-links.ts): survives a key rotation. */
async function liveToken(ctx: DataContext, link: { id: number; tokenKeyId: string }): Promise<string> {
  if (isKnownKeyId(link.tokenKeyId)) {
    const derived = personalInviteLinkTokenFor(link.id, link.tokenKeyId);
    if (hashToken(derived) === (await personalInvitesRepo.tokenHash(ctx, link.id))) {
      return shortInviteToken(link.id, derived);
    }
  }
  const token = personalInviteLinkTokenFor(link.id);
  await personalInvitesRepo.setTokenHash(ctx, link.id, hashToken(token));
  return shortInviteToken(link.id, token);
}
