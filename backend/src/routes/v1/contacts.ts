import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  contactsRepo,
  notificationsRepo,
  organisationVouchesRepo,
  usersRepo,
  type DataContext,
} from "../../data/index.ts";
import { AUTHENTICATED, defineRoute } from "../../http/define-route.ts";
import { ok } from "../../http/envelope.ts";
import { Problem } from "../../http/problems.ts";
import { t } from "../../lib/i18n.ts";
import { syncBadge } from "../../modules/notifications/badge-sync.ts";
import {
  notifyContactAccepted,
  notifyContactRequest,
  retellContactRequestQuietly,
  withdrawContactRequestNotification,
} from "../../modules/notifications/producers.ts";
import {
  ContactRelationSchema,
  CreateContactRequestBodySchema,
  MyContactsSchema,
} from "../../schemas/contacts.ts";
import organisationMessages from "../../messages/organisations.ts";
import userMessages from "../../messages/users.ts";

/**
 * KONTAKTER — OSO-2339, spec theta-internal/plans/superpowers/specs/2026-12-13-kontakter-design.md.
 *
 * A private, mutual list. Everything here is under `/me/`: nobody can read,
 * add to or take from anybody else's, and a request or a contact that is not
 * the caller's is the same `404` as one that does not exist.
 *
 * NOTHING HERE IS AN ORACLE (the spec's anti-goals). A declined request still
 * reads as sent to its sender, and so does one to or from a blocked pair; a
 * second request within 30 days of a decline changes nothing and tells
 * nobody; the 200 cap counts what the sender sees as sent, declined ones
 * included. `DELETE /me/contacts/{userId}` answers `204` for any id.
 *
 * A REQUEST NOT ACCEPTED IN 90 DAYS GOES (Niels, 2026-12-21), pending or
 * declined alike, so its going tells nothing either: the nightly purge
 * withdraws it, and from then on it is exactly a withdrawn one
 * (`contactsRepo.withdrawExpiredRequestsForJob`).
 *
 * An accepted request is the only way two people become contacts: a personal
 * invite link makes none (spec revision R1).
 *
 * NOT FOR ORGANISATIONS OR THEIR VOUCHES (drizzle/0216, 0217). An
 * organisation's account takes part in no direct conversation, so it sends no
 * request and is sent none. Somebody verified only by an organisation's vouch
 * writes only inside its groups, and every write here is under `/me/`, so the
 * scope gate refuses them sending and accepting alike (`403
 * organisationScopeOnly`): no request goes to them either, and a request that
 * reached them before the vouch is not shown. Both are public on the profile
 * (`can.contact`), so the `404` tells nothing.
 */

/**
 * D6: what the sender may have outstanding at once. Each one counts until it
 * is accepted, withdrawn, or `contactsRepo.REQUEST_EXPIRY_DAYS` (90) old.
 */
export const MAX_OUTSTANDING_REQUESTS = 200;
/** D6: how long a decline holds off the same sender. */
const COOLDOWN_MS = 30 * 24 * 60 * 60 * 1000;

const RequestParams = z.object({ id: z.coerce.number().int().positive() });
const UserParams = z.object({ userId: z.coerce.number().int().positive() });

export async function contactRoutes(app: FastifyInstance): Promise<void> {
  defineRoute(app, {
    method: "GET",
    url: "/me/contacts",
    visibility: AUTHENTICATED,
    summary: "Mine kontakter og kontaktanmodninger.",
    description:
      "The caller's contacts A-Å, the requests waiting on them and their own " +
      "(\"Sendt\"), newest first. Not paged: a list nobody else sees and " +
      "nobody is added to without saying yes. A request the caller declined " +
      "is gone from `incoming`; one of theirs that was declined is still in " +
      "`outgoing`, as it always reads to them. A request not accepted within " +
      "90 days of its `createdAt` is gone from both, declined or not, as if " +
      "its sender had withdrawn it (swept nightly).",
    response: { data: MyContactsSchema },
    handler: async (request) => {
      const viewer = viewerOf(request);
      // A request they cannot accept (vouched only, see the top) is not offered.
      const mayAccept = request.authVerification !== "organisation";
      const out = await request.data(async (ctx) => {
        const [mine, requests] = await Promise.all([
          contactsRepo.contactsOf(ctx, viewer),
          contactsRepo.requestsOf(ctx, viewer),
        ]);
        const people = await usersRepo.userSummariesByIds(ctx, [
          ...mine.map((c) => c.userId),
          ...requests.incoming.map((r) => r.fromUserId),
          ...requests.outgoing.map((r) => r.toUserId),
        ]);
        const contacts = mine.flatMap((c) => {
          const user = people.get(c.userId);
          return user ? [{ user, since: c.since.toISOString() }] : [];
        });
        contacts.sort((a, b) => (a.user.name ?? "").localeCompare(b.user.name ?? "", "da"));
        const asRequest = (r: contactsRepo.RequestRow, otherId: number) => {
          const user = people.get(otherId);
          return user ? [{ id: r.id, user, createdAt: r.createdAt.toISOString() }] : [];
        };
        return {
          contacts,
          incoming: mayAccept ? requests.incoming.flatMap((r) => asRequest(r, r.fromUserId)) : [],
          outgoing: requests.outgoing.flatMap((r) => asRequest(r, r.toUserId)),
        };
      });
      return ok(out);
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/me/contact-requests",
    visibility: AUTHENTICATED,
    summary: "Tilføj som kontakt.",
    description:
      "VERIFIED CALLERS ONLY (D6), whatever the date of mandatory " +
      "verification: `403 identityVerificationRequired` otherwise. Answers " +
      "where the two now stand. If the person has a request to the caller " +
      "waiting, this accepts it (`contact`). Otherwise it is a request " +
      "(`outgoing`), and the person is told once. Sending again is the same " +
      "answer and tells nobody again. A request to or from somebody either " +
      "of the two has blocked, and one within 30 days of the person " +
      "declining the caller's last, answers `outgoing` too and goes nowhere. " +
      "`422` past 200 of the caller's own not withdrawn; one not accepted " +
      "within 90 days is withdrawn by itself and stops counting, and asking " +
      "again after that is a new request. `404` for an id that " +
      "names nobody who can be a contact: a bot, an organisation's account, " +
      "somebody verified only by an organisation's vouch (`can.contact`). " +
      "`403` for an organisation's account.",
    schema: { body: CreateContactRequestBodySchema },
    response: { data: ContactRelationSchema },
    handler: async (request) => {
      const viewer = viewerOf(request);
      if (request.authVerification === null) throw new Problem("identityVerificationRequired");
      if (request.optionalUser()?.isOrganisation) {
        throw new Problem("forbidden", { message: t(organisationMessages).personOnly });
      }
      const targetId = request.body.userId;
      if (targetId === viewer) {
        throw new Problem("validationFailed", { message: t(userMessages).cannotContactSelf });
      }
      const { retell, ...out } = await request.data((ctx) => addContact(ctx, viewer, targetId));
      // Accepting their waiting request read its bell rows: the phones' badge follows.
      if (out.state === "contact") await syncBadge(viewer);
      // A withdraw took the row; the quiet resend puts it back, unpinged.
      if (retell) await retellContactRequestQuietly({ fromUserId: viewer, toUserId: targetId }, { seen: retell === "seen" });
      return ok(out);
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/me/contact-requests/:id/accept",
    visibility: AUTHENTICATED,
    summary: "Accepter en kontaktanmodning.",
    description:
      "A request waiting on the caller: the two become contacts and the " +
      "sender is told. Answers `contact`. From a sender who can no longer be " +
      "a contact (as for `POST /me/contact-requests`) it is declined instead, " +
      "as the decline route does, and answers `none`. `404` for anything " +
      "else (not theirs, answered, withdrawn).",
    schema: { params: RequestParams },
    response: { data: ContactRelationSchema },
    handler: async (request) => {
      const viewer = viewerOf(request);
      const { out, read } = await request.data(async (ctx) => {
        const row = await contactsRepo.findRequest(ctx, request.params.id);
        if (!row || row.toUserId !== viewer) throw new Problem("notFound");
        if (!(await isContactable(ctx, row.fromUserId))) {
          // Nobody to become a contact with: answered as a decline, so it leaves the list and the bell.
          const fromUserId = await contactsRepo.declineRequest(ctx, viewer, row.id);
          if (fromUserId == null) throw new Problem("notFound");
          const ids = await notificationsRepo.markContactRequestNotificationsRead(ctx, fromUserId);
          return { out: { state: "none" as const, requestId: null }, read: ids.length };
        }
        await contactsRepo.lockPair(ctx, viewer, row.fromUserId);
        // Read again under the lock: the sender may have withdrawn meanwhile.
        const live = await contactsRepo.requestBetween(ctx, row.fromUserId, viewer);
        if (!live || live.id !== row.id || live.declinedAt || live.withdrawnAt) throw new Problem("notFound");
        return { out: await accept(ctx, viewer, row.fromUserId), read: 0 };
      });
      if (out.state === "contact" || read > 0) await syncBadge(viewer);
      return ok(out);
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/me/contact-requests/:id/decline",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Afvis en kontaktanmodning.",
    description:
      "204. SILENT: the sender is not told and keeps seeing it as sent, and " +
      "cannot ask again for 30 days. `404` for a request not waiting on the caller.",
    schema: { params: RequestParams },
    response: { noContent: true },
    handler: async (request) => {
      const viewer = viewerOf(request);
      const read = await request.data(async (ctx) => {
        const fromUserId = await contactsRepo.declineRequest(ctx, viewer, request.params.id);
        if (fromUserId == null) throw new Problem("notFound");
        return (await notificationsRepo.markContactRequestNotificationsRead(ctx, fromUserId)).length;
      });
      if (read > 0) await syncBadge(viewer);
    },
  });

  defineRoute(app, {
    method: "DELETE",
    url: "/me/contact-requests/:id",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Træk en kontaktanmodning tilbage.",
    description:
      "204: the caller's own request is gone from the person's list, and " +
      "their notification of it with it. A decline still holds its 30 days. " +
      "`404` for a request that is not the caller's, or is already withdrawn.",
    schema: { params: RequestParams },
    response: { noContent: true },
    handler: async (request) => {
      const viewer = viewerOf(request);
      const toUserId = await request.data(async (ctx) => {
        const to = await contactsRepo.withdrawRequest(ctx, viewer, request.params.id);
        if (to == null) throw new Problem("notFound");
        return to;
      });
      await withdrawContactRequestNotification({ fromUserId: viewer, toUserId });
    },
  });

  defineRoute(app, {
    method: "DELETE",
    url: "/me/contacts/:userId",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Fjern som kontakt.",
    description:
      "204 for EVERY id, a contact or not, so it probes nothing. Removed for " +
      "both, told to neither.",
    schema: { params: UserParams },
    response: { noContent: true },
    handler: async (request) => {
      const viewer = viewerOf(request);
      await request.data(async (ctx) => {
        await contactsRepo.removeContact(ctx, viewer, request.params.userId);
      });
    },
  });
}

function viewerOf(request: FastifyRequest): number {
  const viewer = request.optionalUser();
  if (!viewer) throw new Problem("unauthenticated");
  return viewer.id;
}

/** Accept the other's request: contacts, and they hear who accepted. */
async function accept(ctx: DataContext, viewerId: number, requesterId: number) {
  if (await contactsRepo.makeContact(ctx, viewerId, requesterId)) {
    await notifyContactAccepted(ctx, { requesterId, accepterId: viewerId });
    // Answered, so read (OSO-2340): the bell stops counting it.
    await notificationsRepo.markContactRequestNotificationsRead(ctx, requesterId);
    return { state: "contact" as const, requestId: null };
  }
  return { state: "none" as const, requestId: null };
}

/**
 * Somebody who can be a contact at all, for sending and accepting alike: not
 * a bot, an organisation's account or a person verified only by an
 * organisation's vouch (see the top). Sending to one is the same `404` for
 * each, so it tells nothing; accepting a request from one declines it.
 */
async function isContactable(ctx: DataContext, userId: number): Promise<boolean> {
  const user = await usersRepo.findUserProfileById(ctx, userId);
  if (!user || !user.active || user.staged || user.isBot || user.isOrganisation) return false;
  return !(await organisationVouchesRepo.isVouchedOnly(ctx, userId));
}

/**
 * "Tilføj som kontakt", all of D6 in one place, under the pair's lock. The
 * order matters: a contact or the other's waiting request first, then
 * anything already sent (the same answer, nothing new), then the cap (for
 * every new send alike, so it cannot tell a blocked pair from another), and
 * only then whether it really goes anywhere.
 */
async function addContact(
  ctx: DataContext,
  viewerId: number,
  targetId: number,
): Promise<{ state: "contact" | "outgoing" | "none"; requestId: number | null; retell?: "seen" | "unseen" }> {
  if (!(await isContactable(ctx, targetId))) throw new Problem("notFound");
  await contactsRepo.lockPair(ctx, viewerId, targetId);
  if (await contactsRepo.areContacts(ctx, viewerId, targetId)) return { state: "contact" as const, requestId: null };

  const blocked = await contactsRepo.blockedEitherWay(ctx, viewerId, targetId);
  const theirs = await contactsRepo.requestBetween(ctx, targetId, viewerId);
  // Theirs is still "sent" to them, declined or not: saying yes now is accepting it.
  if (!blocked && theirs && theirs.withdrawnAt == null) return accept(ctx, viewerId, targetId);

  const mine = await contactsRepo.requestBetween(ctx, viewerId, targetId);
  if (mine && mine.withdrawnAt == null) return { state: "outgoing" as const, requestId: mine.id };

  if ((await contactsRepo.outstandingCount(ctx, viewerId)) >= MAX_OUTSTANDING_REQUESTS) {
    throw new Problem("validationFailed", { message: t(userMessages).tooManyContactRequests, expected: true });
  }

  const now = Date.now();
  const coolingDown = mine?.declinedAt != null && now - mine.declinedAt.getTime() < COOLDOWN_MS;
  // Looks sent, goes nowhere: declined from the start, or still declined.
  const silent = blocked || coolingDown;
  // Told once per 30 days: a withdraw-and-send loop does not ping them again.
  // Worked out the same way on every path, silent or not, so the row the
  // sender reads back (its `createdAt`) cannot tell a block or a decline.
  // One edge this accepts: a silent resend moves `createdAt` too, so after an
  // unblock, a withdraw and resend within 30 days of it gets a bell row but no
  // push or e-mail. Rare, and it tells the sender nothing.
  const renotify = !mine || now - mine.createdAt.getTime() >= COOLDOWN_MS;
  const id = await contactsRepo.putRequest(ctx, viewerId, targetId, { declined: silent, renotify });
  if (renotify && !silent) await notifyContactRequest(ctx, { fromId: viewerId, toId: targetId, requestId: id });
  // Not renotified, it still waits in their bell: the withdraw took its row,
  // so the route writes it back after the commit, without a push or e-mail.
  // Its `createdAt` stays, and with it R12's 90-day clock. "seen": the last
  // send was a real notice (never declined), so the row comes back read at that
  // date and the badge does not move. "unseen": the current `createdAt` came
  // from a silent send (a block, or a resend after their decline), so they were
  // never told of this request: an unread row, and the badge follows.
  const retell = !renotify && !silent ? (mine?.declinedAt == null ? "seen" : "unseen") : undefined;
  return { state: "outgoing" as const, requestId: id, ...(retell ? { retell } : {}) };
}
