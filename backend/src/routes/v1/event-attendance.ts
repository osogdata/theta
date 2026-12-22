import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { DataContext } from "../../data/context.ts";
import { eventAttendanceRepo, eventsRepo, usersRepo } from "../../data/index.ts";
import { cursorFingerprint, decodeCursor, limitOf, pageInfo, paginationFields } from "../../http/cursor.ts";
import { AUTHENTICATED, defineRoute } from "../../http/define-route.ts";
import { ok, okPage } from "../../http/envelope.ts";
import { Problem } from "../../http/problems.ts";
import { t } from "../../lib/i18n.ts";
import eventMessages from "../../messages/events.ts";
import {
  decideAttendance,
  inviteByName,
  replaceInviteList,
  requestAttendance,
} from "../../modules/events/attendance.ts";
import { requireCan } from "../../modules/events/organizers.ts";
import { eventCapabilities } from "../../modules/events/capabilities.ts";
import { withdrawEventAttendanceRequested } from "../../modules/notifications/producers.ts";
import { eventSubject, serializeViewerRequest } from "../../modules/events/serialize.ts";
import { groupSummary } from "../../modules/groups/serialize.ts";
import { userCapabilities } from "../../modules/users/capabilities.ts";
import { userSummary } from "../../modules/users/serialize.ts";
import { SHARED_GROUPS_NAMED } from "../../schemas/user.ts";
import {
  AttendanceDecisionBodySchema,
  AttendanceDecisionResultSchema,
  AttendanceRequestBodySchema,
  AttendanceRequestSchema,
  AttendanceRequestStateSchema,
  InviteeListSchema,
  InvitePeopleBodySchema,
  InvitePeopleResultSchema,
  NamedInviteeListSchema,
  ReplaceInviteesBodySchema,
  ReplaceInviteesResultSchema,
  SeriesScopeQuery,
} from "../../schemas/events.ts";
import { requireVisibleEvent, rsvpState } from "./events.ts";

/**
 * INVITE-ONLY EVENTS — "Efter invitation"
 * (theta-internal/plans/superpowers/specs/2026-10-30-invite-only-events.md, "API contract").
 *
 * The wire's RSVP vocabulary is NOT widened — `myRsvp` stays
 * `going | interested | not_going` for every installed app — so a request
 * travels on its own addresses:
 *
 *   the requester   PUT/DELETE /events/{id}/attendance-request
 *   the editors     GET/PUT    /events/{id}/invitees
 *                   GET/POST   /events/{id}/people-invites   (by name, any event; OSO-2342)
 *                   DELETE     /events/{id}/people-invites/{userId}
 *                   GET        /events/{id}/attendance-requests
 *                   POST       /events/{id}/attendance-requests/decisions
 *
 * Every one resolves the event through `eventVisible` FIRST — a 404
 * byte-identical to a missing event — and only then asks the capability,
 * which is a 403 because the caller is looking at the event (the D7 split
 * every event route keeps). The capabilities are the `can` block's own
 * (`can.requestAttendance`, `can.manageAttendance`), computed by the same
 * function from the same facts.
 */

const EventIdParams = z.object({ id: z.coerce.number().int().positive() });
const NamedInviteeParams = z.object({
  id: z.coerce.number().int().positive(),
  userId: z.coerce.number().int().positive(),
});

const RequestListQuery = z.strictObject({
  status: z.enum(["pending", "declined"]).optional(),
  ...paginationFields,
});

async function capabilitiesFor(ctx: DataContext, event: eventsRepo.EventRow<"discussionPage">) {
  const facts =
    (await eventsRepo.eventViewerFactsFor(ctx, [event.id])).get(event.id) ??
    eventsRepo.NO_EVENT_VIEWER_FACTS;
  return { facts, can: eventCapabilities(eventSubject(event), facts, ctx.viewer.id) };
}

/** Visible, then `can.manageAttendance`, or the right refusal. */
async function requireManager(ctx: DataContext, id: number) {
  const event = await requireVisibleEvent(ctx, id);
  const { can } = await capabilitiesFor(ctx, event);
  if (!can.manageAttendance) {
    throw new Problem("forbidden", {
      message: event.inviteOnly
        ? t(eventMessages).cannotManageAttendance
        : t(eventMessages).notInviteOnly,
    });
  }
  return event;
}

/** The requester's state after a write, read back through the event row. */
async function requestState(ctx: DataContext, id: number) {
  const event = await requireVisibleEvent(ctx, id);
  return {
    myAttendanceRequest: serializeViewerRequest(event.viewerRequest),
    ...rsvpState(await eventsRepo.rsvpSummary(ctx, id)),
  };
}

async function inviteeList(ctx: DataContext, id: number) {
  const invitees = await eventAttendanceRepo.listInvitees(ctx, id);
  const count = (status: string) => invitees.filter((i) => i.status === status).length;
  return {
    invitees,
    counts: {
      total: invitees.length,
      attending: count("attending"),
      declined: count("declined"),
      notResponded: count("not_responded"),
    },
  };
}

/** Visible, then `can.edit` — the organizers — or the right refusal. Also `GET /users?invitableToEvent=`. */
export async function requireOrganizer(ctx: DataContext, id: number) {
  await requireVisibleEvent(ctx, id);
  await requireCan(ctx, id, "canEdit");
}

async function namedInviteeList(ctx: DataContext, id: number) {
  const people = await eventAttendanceRepo.listNamedInvitees(ctx, id);
  return {
    people: people.map((p) => ({
      user: userSummary(p.user),
      status: p.status,
      invitedAt: p.invitedAt.toISOString(),
    })),
  };
}

export async function eventAttendanceRoutes(app: FastifyInstance): Promise<void> {
  /* the requester */

  defineRoute(app, {
    method: "PUT",
    url: "/events/:id/attendance-request",
    visibility: AUTHENTICATED,
    summary: "Anmod om at deltage i en begivenhed efter invitation.",
    description:
      "An `inviteOnly` event, and the caller is not on its invite list: ask " +
      "the organisers (`can.requestAttendance`). Idempotent while the request " +
      "is pending — asking again rewrites the note and tells nobody; the " +
      "first request tells the creator and the co-editors. A pending request " +
      "holds no seat and is accepted when the event is full. `409 conflict` " +
      "when the request was declined (final for the requester), when the " +
      "caller is listed or an editor (they `PUT /events/{id}/rsvp`), when " +
      "they are already going or interested, and on an event that is not " +
      "invite-only. `joinGroup: true` asks to join the `signupGroup` if and " +
      "when the request is approved. No `Idempotency-Key`: a singleton.",
    schema: { params: EventIdParams, body: AttendanceRequestBodySchema },
    response: { data: AttendanceRequestStateSchema },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const id = request.params.id;

      const state = await request.data(async (ctx) => {
        const event = await requireVisibleEvent(ctx, id);
        const { facts, can } = await capabilitiesFor(ctx, event);
        if (!event.inviteOnly) {
          throw new Problem("conflict", { message: t(eventMessages).notInviteOnly });
        }
        if (event.viewerRequest?.status === "declined") {
          throw new Problem("conflict", { message: t(eventMessages).requestDeclined });
        }
        if (can.rsvp) {
          throw new Problem("conflict", { message: t(eventMessages).requestNotNeeded });
        }
        // Pending: the same request again, a new note. Otherwise the flag decides.
        if (event.viewerRequest?.status !== "pending" && !can.requestAttendance) {
          throw new Problem("conflict", { message: t(eventMessages).requestNotOpen });
        }
        await requestAttendance(ctx, {
          eventId: id,
          userId: user.id,
          note: request.body.note || null,
          joinGroupId:
            request.body.joinGroup === true && event.openSignup && !facts.isMember
              ? event.signupGroupId
              : null,
        });
        return requestState(ctx, id);
      });
      return ok(state);
    },
  });

  defineRoute(app, {
    method: "DELETE",
    url: "/events/:id/attendance-request",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Træk din anmodning om at deltage tilbage.",
    description:
      "Withdraws a PENDING request — the row is gone, and the caller may ask " +
      "again. 200 with the state whatever there was: no request is a no-op, " +
      "and a DECLINED one is kept (it is not its owner's to delete), so the " +
      "answer then still carries it.",
    schema: { params: EventIdParams },
    response: { data: AttendanceRequestStateSchema },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const id = request.params.id;
      const state = await request.data(async (ctx) => {
        await requireVisibleEvent(ctx, id);
        await eventAttendanceRepo.deletePendingRequest(ctx, id, user.id);
        // The organisers' "asks to attend" row goes with it (OSO-1305).
        await withdrawEventAttendanceRequested(ctx, { eventId: id, requesterIds: [user.id] });
        return requestState(ctx, id);
      });
      return ok(state);
    },
  });

  /* the editors: the invite list */

  defineRoute(app, {
    method: "GET",
    url: "/events/:id/invitees",
    visibility: AUTHENTICATED,
    summary: "Invitationslisten og hvad der er blevet af hver adresse.",
    description:
      "`can.manageAttendance` only (`403` otherwise, `404` for an event the " +
      "caller may not see). The whole list, alphabetically — not paginated; " +
      "it is capped at 5000 on write. `attending` = an active account with " +
      "that e-mail is going or interested, `declined` = it was declined, " +
      "anything else — no account included — is `not_responded`.",
    schema: { params: EventIdParams },
    response: { data: InviteeListSchema },
    handler: async (request) => {
      const id = request.params.id;
      const list = await request.data(async (ctx) => {
        await requireManager(ctx, id);
        return inviteeList(ctx, id);
      });
      return ok(list);
    },
  });

  defineRoute(app, {
    method: "PUT",
    url: "/events/:id/invitees",
    // An organisers' write: every group of the event in the vouch (drizzle/0217).
    vouched: "organiser",
    visibility: AUTHENTICATED,
    summary: "Erstat invitationslisten.",
    description:
      "REPLACES the list. Each address is trimmed and lower-cased; duplicates " +
      "fold; an invalid one is a `422` naming its index (`emails.N`); at most " +
      "5000. Adding an address approves that person's PENDING request, " +
      "oldest first while seats last (the rest stay pending) — `autoApproved` " +
      "says how many. Removing one removes nobody from the event. The list " +
      "mirrors the organisers' own source: approving a request does not add " +
      "to it.",
    schema: { params: EventIdParams, querystring: SeriesScopeQuery, body: ReplaceInviteesBodySchema },
    response: { data: ReplaceInviteesResultSchema },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const id = request.params.id;
      const result = await request.data(async (ctx) => {
        // OSO-1283: `?scope=following` gives every later date of the series the same list.
        const ids = request.query.scope === "following" ? (await eventsRepo.seriesFrom(ctx, id)).map((e) => e.id) : [];
        for (const other of ids.filter((e) => e !== id)) {
          await requireManager(ctx, other);
          await replaceInviteList(ctx, { eventId: other, editorId: user.id, emails: request.body.emails });
        }
        await requireManager(ctx, id);
        const changed = await replaceInviteList(ctx, {
          eventId: id,
          editorId: user.id,
          emails: request.body.emails,
        });
        return { ...(await inviteeList(ctx, id)), ...changed };
      });
      return ok(result);
    },
  });

  /* the organizers: people invited by name (OSO-2342, Kontakter D10) */

  defineRoute(app, {
    method: "GET",
    url: "/events/:id/people-invites",
    visibility: AUTHENTICATED,
    summary: "De personer, der er inviteret ved navn.",
    description:
      "The event's organizers only (`can.edit`; `403` otherwise, `404` for an " +
      "event the caller may not see), on any event. A-Å, not paginated. " +
      "`status` as on `GET /events/{id}/invitees`: `attending` = going or " +
      "interested, `declined` = declined by the organizers, anything else " +
      "`not_responded`.",
    schema: { params: EventIdParams },
    response: { data: NamedInviteeListSchema },
    handler: async (request) => {
      const id = request.params.id;
      const list = await request.data(async (ctx) => {
        await requireOrganizer(ctx, id);
        return namedInviteeList(ctx, id);
      });
      return ok(list);
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/events/:id/people-invites",
    visibility: AUTHENTICATED,
    vouched: "organiser",
    summary: "Inviter personer på Theta til en begivenhed.",
    description:
      "\"Inviter personer\": the event's organizers only (`can.edit`), on any " +
      "event. At most 50 `userIds` per call (`422` above). Adds them to the " +
      "event's invite list, which on an invite-only event lets them in " +
      "exactly as an invited e-mail address does, and approves a pending " +
      "request of theirs while seats last (`autoApproved`). Each person new " +
      "on the list is told once (`event_invitation`, bell and push): never " +
      "again on a re-invite, never across a block either way, and not if " +
      "they already said yes or were declined. Somebody whose invite was " +
      "taken back (`DELETE …/people-invites/{userId}`) is put back on the " +
      "list and counted in `added`, but is not told again and does not count " +
      "under the caps again. Left out WITHOUT A WORD: the " +
      "caller, an account that is gone, anybody the caller could not find in " +
      "the people picker (`GET /users?messageableBy=me`), somebody the " +
      "organizers removed, and — unless the event is groupless, or a " +
      "stranger could open it through its groups (members-only counts as " +
      "open only when it is invite-only) — anybody who is not an active " +
      "member of one of its groups that the caller is also in. A block never " +
      "changes who is added, so neither `added` nor the list says who " +
      "blocked whom. Two caps per caller per rolling day: 30 people who " +
      "share no group with them and are not their contacts, and 200 named " +
      "invites in all. A send that takes the caller past one is refused " +
      "whole: `429` with `Retry-After` when it would fit later, `422` when " +
      "it never could (send fewer). Answers the list as `GET` does.",
    schema: { params: EventIdParams, body: InvitePeopleBodySchema },
    response: { data: InvitePeopleResultSchema },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const id = request.params.id;
      const result = await request.data(async (ctx) => {
        await requireOrganizer(ctx, id);
        const changed = await inviteByName(ctx, {
          eventId: id,
          organizerId: user.id,
          userIds: request.body.userIds,
        });
        return { ...(await namedInviteeList(ctx, id)), ...changed };
      });
      return ok(result);
    },
  });

  defineRoute(app, {
    method: "DELETE",
    url: "/events/:id/people-invites/:userId",
    visibility: AUTHENTICATED,
    vouched: "organiser",
    summary: "Træk en invitation ved navn tilbage.",
    description:
      "The event's organizers only (`can.edit`; `403` otherwise, `404` for an " +
      "event the caller may not see). Takes the person off the list of people " +
      "invited by name, as removing an address from `PUT …/invitees` does: on " +
      "an invite-only event the invite no longer lets them in. It removes " +
      "nobody from the event (an RSVP they have stays), the person is not " +
      "told, and their invitation notification stays. It refunds nothing of " +
      "the caller's daily caps, and a later re-invite does not notify them " +
      "again. Somebody not on the list, or already taken back, is a no-op. " +
      "Answers the list as `GET` does.",
    schema: { params: NamedInviteeParams },
    response: { data: NamedInviteeListSchema },
    handler: async (request) => {
      const { id, userId } = request.params;
      const list = await request.data(async (ctx) => {
        await requireOrganizer(ctx, id);
        await eventAttendanceRepo.withdrawNamedInvitee(ctx, id, userId);
        return namedInviteeList(ctx, id);
      });
      return ok(list);
    },
  });

  /* the editors: the requests */

  defineRoute(app, {
    method: "GET",
    url: "/events/:id/attendance-requests",
    visibility: AUTHENTICATED,
    summary: "Anmodninger om at deltage, ældste først.",
    description:
      "`can.manageAttendance` only. `?status=pending` (the default) or " +
      "`declined`. Cursor-paged on the order people asked, oldest first, as " +
      "`GET /events/{id}/rsvps` is.",
    schema: { params: EventIdParams, querystring: RequestListQuery },
    response: { collection: AttendanceRequestSchema },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const id = request.params.id;
      const status = request.query.status ?? "pending";
      const limit = limitOf(request.query);
      const fingerprint = cursorFingerprint("eventAttendanceRequests", id, status);
      const after = request.query.cursor ? decodeCursor(request.query.cursor, fingerprint) : null;

      const viewerId = user.id;
      const { result, shared, facts } = await request.data(async (ctx) => {
        await requireManager(ctx, id);
        const result = await eventAttendanceRepo.listAttendanceRequestsPage(ctx, id, {
          status,
          limit,
          after: after ? { key: after.key, id: after.id } : null,
        });
        // OSO-1340: who is asking — the people-search rows' "Fælles: …", for the page in one read.
        const ids = result.rows.map((r) => r.userId);
        const [shared, facts] = await Promise.all([
          usersRepo.sharedGroupsPreview(ctx, ids, SHARED_GROUPS_NAMED),
          // OSO-1341's verdict needs more than the shared groups: the requester's setting, a bot, the review account.
          usersRepo.messagingFactsFor(ctx, viewerId, ids),
        ]);
        return { result, shared, facts };
      });

      return okPage(
        result.rows.map((r) => {
          const mine = shared.get(r.userId);
          return {
            // A bot never asks to attend.
            user: userSummary({ id: r.userId, name: r.name, avatarUploadId: r.avatarUploadId, isBot: false, nameVerified: r.nameVerified }),
            status: r.status,
            note: r.note,
            responseMessage: r.responseMessage,
            createdAt: r.createdAt.toISOString(),
            decidedAt: r.decidedAt ? r.decidedAt.toISOString() : null,
            mitIdVerifiedAt: r.mitIdVerifiedAt ? r.mitIdVerifiedAt.toISOString() : null,
            thetaVerifiedAt: r.thetaVerifiedAt ? r.thetaVerifiedAt.toISOString() : null,
            memberSince: r.memberSince.toISOString(),
            sharedGroups: mine ? { groups: mine.groups.map(groupSummary), total: mine.total } : null,
            can: {
              // The profile's `can.message`, from the verdict `POST /conversations` enforces —
              // so "Skriv" follows that rule wherever it moves. It reads no block, so none is
              // looked up.
              message: userCapabilities({
                subjectId: r.userId,
                viewerId,
                sharesGroup: mine !== undefined,
                isBlockedByViewer: false,
                ...facts.get(r.userId)!,
              }).message,
            },
          };
        }),
        pageInfo({
          limit,
          hasMore: result.hasMore,
          fingerprint,
          last: result.last ? { unpinned: true, key: result.last.key, id: result.last.id } : null,
        }),
      );
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/events/:id/attendance-requests/decisions",
    // An organisers' write: every group of the event in the vouch (drizzle/0217).
    vouched: "organiser",
    visibility: AUTHENTICATED,
    summary: "Godkend eller afvis anmodninger — én eller mange.",
    description:
      "`can.manageAttendance` only. Up to 200 people with a row on the event. " +
      "`approve` turns requested/declined into `going` — ALL OR NOTHING " +
      "against capacity (`409 eventAtCapacity` when the batch does not fit) " +
      "— and joins the sign-up group a requester asked for. `decline` turns " +
      "requested/going/interested into `declined`, which is also how an " +
      "attendee is removed; `message` (decline only, else `422`) goes to the " +
      "people newly declined, from \"the organisers\". People already where " +
      "the decision puts them, and ids with no row, are left alone and not " +
      "counted. Idempotent by construction, so no `Idempotency-Key`.",
    schema: { params: EventIdParams, body: AttendanceDecisionBodySchema },
    response: { data: AttendanceDecisionResultSchema },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const id = request.params.id;
      const body = request.body;
      const message = body.message || null;
      if (body.decision === "approve" && message != null) {
        throw new Problem("validationFailed", {
          fields: [{ path: "message", code: "validationFailed", message: t(eventMessages).messageOnlyOnDecline }],
        });
      }
      const result = await request.data(async (ctx) => {
        await requireManager(ctx, id);
        const decided = await decideAttendance(ctx, {
          eventId: id,
          deciderId: user.id,
          userIds: body.userIds,
          decision: body.decision,
          message,
        });
        const summary = rsvpState(await eventsRepo.rsvpSummary(ctx, id)).rsvpSummary;
        return {
          ...decided,
          rsvpSummary: summary,
          pendingRequestCount: await eventAttendanceRepo.pendingRequestCount(ctx, id),
        };
      });
      return ok(result);
    },
  });
}
