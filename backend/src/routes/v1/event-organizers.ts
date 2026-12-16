import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { eventOrganizersRepo, eventsRepo, usersRepo } from "../../data/index.ts";
import type { DataContext } from "../../data/context.ts";
import { AUTHENTICATED, defineRoute } from "../../http/define-route.ts";
import { ok } from "../../http/envelope.ts";
import { EventRemovalSchema } from "../../schemas/events.ts";
import { UserSummarySchema } from "../../schemas/user.ts";
import { Problem } from "../../http/problems.ts";
import { requireCan } from "../../modules/events/organizers.ts";
import { notifyEventEditorAdded, withdrawEventRsvp } from "../../modules/notifications/producers.ts";
import { t } from "../../lib/i18n.ts";
import eventMessages from "../../messages/events.ts";

/**
 * CO-EDITORS AND THE MUTE — OSO-1228
 *
 * Two singletons at fixed addresses (D10b), idempotent by construction, so no
 * `Idempotency-Key`: `PUT` sets, `DELETE` clears, and either is a 204 whether
 * or not anything changed. The event's own document carries the result
 * (`editors`, `muted`), so a client re-reads it rather than splicing.
 */

const EventIdParams = z.object({ id: z.coerce.number().int().positive() });
const EditorParams = z.object({
  id: z.coerce.number().int().positive(),
  userId: z.coerce.number().int().positive(),
});

/** An event the viewer may open, or a 404 — the same answer `GET /events/{id}` gives. */
async function requireVisible(ctx: DataContext, id: number): Promise<eventsRepo.EventRow<"discussionPage">> {
  const row = await eventsRepo.findEventForDiscussionPage(ctx, id);
  if (!row) throw new Problem("notFound");
  return row;
}

/**
 * OSO-1643 (D8): the organizers of a GROUPLESS event — its author and its
 * co-organizers in force (`can.removeAttendees`). A 403 for anybody else who
 * can open it; a group event has no removals at all.
 */
async function requireRemover(ctx: DataContext, id: number): Promise<eventsRepo.EventRow<"discussionPage">> {
  const event = await requireVisible(ctx, id);
  const facts = (await eventsRepo.eventViewerFactsFor(ctx, [id])).get(id);
  if (!facts?.groupless || !facts.canEdit) {
    throw new Problem("forbidden", { message: t(eventMessages).cannotRemoveAttendees });
  }
  return event;
}

export async function eventOrganizerRoutes(app: FastifyInstance): Promise<void> {
  /* OSO-1643 (D8): removing a person from a groupless event, and the undo. */

  defineRoute(app, {
    method: "PUT",
    url: "/events/:id/removals/:userId",
    // An organisers' write: every group of the event in the vouch (drizzle/0216).
    vouched: "organiser",
    visibility: AUTHENTICATED,
    summary: "Fjern en person fra begivenheden.",
    description:
      "OSO-1643, a GROUPLESS event only, `can.removeAttendees` (`403` " +
      "otherwise). Their answer (or request) and any co-organizer grant go; " +
      "until the `DELETE` they cannot answer or ask again (`403`) and do not " +
      "read the discussion, while the event's page still opens for them. The " +
      "author cannot be removed (`422`). Idempotent: `204` also when they " +
      "already were.",
    schema: { params: EditorParams },
    response: { noContent: true },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const { id, userId } = request.params;
      await request.data(async (ctx) => {
        const event = await requireRemover(ctx, id);
        if (userId === event.authorId) {
          throw new Problem("validationFailed", {
            fields: [{ path: "userId", code: "validationFailed", message: t(eventMessages).cannotRemoveAuthor }],
          });
        }
        if ((await usersRepo.userSummariesByIds(ctx, [userId])).size === 0) throw new Problem("notFound");
        await eventsRepo.removeFromEvent(ctx, { eventId: id, userId, removedById: user.id });
        await withdrawEventRsvp(ctx, { eventId: id, userIds: [userId] });
      });
    },
  });

  defineRoute(app, {
    method: "DELETE",
    url: "/events/:id/removals/:userId",
    // An organisers' write: every group of the event in the vouch (drizzle/0216).
    vouched: "organiser",
    visibility: AUTHENTICATED,
    summary: "Fortryd at en person blev fjernet fra begivenheden.",
    description:
      "OSO-1643. `can.removeAttendees`, as the `PUT`. They may answer again; " +
      "their old answer does not come back. `204` also when they were not removed.",
    schema: { params: EditorParams },
    response: { noContent: true },
    handler: async (request) => {
      if (!request.optionalUser()) throw new Problem("unauthenticated");
      const { id, userId } = request.params;
      await request.data(async (ctx) => {
        await requireRemover(ctx, id);
        await eventsRepo.restoreToEvent(ctx, { eventId: id, userId });
      });
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/events/:id/removals",
    visibility: AUTHENTICATED,
    summary: "De personer, arrangørerne har fjernet fra begivenheden.",
    description: "OSO-1643. `can.removeAttendees`, as the `PUT`; newest first. For the undo.",
    schema: { params: EventIdParams },
    response: { data: z.array(EventRemovalSchema) },
    handler: async (request) => {
      if (!request.optionalUser()) throw new Problem("unauthenticated");
      const { id } = request.params;
      const removals = await request.data(async (ctx) => {
        await requireRemover(ctx, id);
        const rows = await eventsRepo.eventRemovalsFor(ctx, id);
        const people = await usersRepo.userSummariesByIds(ctx, rows.map((r) => r.userId));
        return rows.flatMap((r) => {
          const person = people.get(r.userId);
          return person ? [{ user: person, removedAt: r.removedAt.toISOString() }] : [];
        });
      });
      return ok(removals);
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/events/:id/mention-candidates",
    visibility: AUTHENTICATED,
    summary: "Dem, man kan nævne i en begivenheds diskussion.",
    description:
      "OSO-1643 (D10), a GROUPLESS event: its organizers and the people going " +
      "or interested, not the caller, ordered by name. `404` for a group " +
      "event (its composer names the discussion group's members) and for a " +
      "caller who does not read the discussion (`can.readDiscussion`).",
    schema: { params: EventIdParams },
    response: { data: z.array(UserSummarySchema) },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const { id } = request.params;
      const people = await request.data(async (ctx) => {
        await requireVisible(ctx, id);
        const facts = (await eventsRepo.eventViewerFactsFor(ctx, [id])).get(id);
        if (!facts?.groupless || !facts.isListed) throw new Problem("notFound");
        const ids = (await eventsRepo.grouplessPeopleIds(ctx, id)).filter((uid) => uid !== user.id);
        const found = await usersRepo.userSummariesByIds(ctx, ids);
        return [...found.values()].sort((a, b) => (a.name ?? "").localeCompare(b.name ?? "", "da"));
      });
      return ok(people);
    },
  });

  defineRoute(app, {
    method: "PUT",
    url: "/events/:id/editors/:userId",
    // An organisers' write: every group of the event in the vouch (drizzle/0216).
    vouched: "organiser",
    visibility: AUTHENTICATED,
    summary: "Gør et medlem til redaktør af begivenheden.",
    description:
      "OSO-1228. `can.manageEditors`: while a group organizes the event, an " +
      "active admin of THAT group; otherwise the creator or an active admin " +
      "of one of its groups — never an editor. " +
      "The person must be an ACTIVE member of one of the event's groups " +
      "(`422`); their rights lapse while they are not, and come back if they " +
      "rejoin; an id that is nobody's is the same `422`. Naming the creator " +
      "is a no-op. " +
      "OSO-1643: on a groupless event the person must instead be GOING or " +
      "INTERESTED and not removed (`422`). " +
      "A new editor is notified.",
    schema: { params: EditorParams },
    response: { noContent: true },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const { id, userId } = request.params;
      await request.data(async (ctx) => {
        const event = await requireVisible(ctx, id);
        await requireCan(ctx, id, "canManageEditors");
        if (userId === event.authorId) return;
        // OSO-1643: nobody is named an organizer of a groupless event without
        // having said yes to it. Behind the RSVP lock, so a removal or a
        // "not going" cannot slip between this check and the grant. Naming a
        // co-organizer already in force again is a no-op, whatever they have
        // answered since; a removal ends the grant, so it is checked anew.
        if (event.groupless) {
          if ((await eventOrganizersRepo.activeEditorsFor(ctx, [id])).some((e) => e.userId === userId)) return;
          await eventsRepo.lockEventForRsvp(ctx, id, userId);
          if (!(await eventsRepo.isActiveAttendee(ctx, id, userId))) {
            throw new Problem("validationFailed", {
              fields: [{ path: "userId", code: "validationFailed", message: t(eventMessages).editorNotAttendee }],
            });
          }
        }
        const added = await eventOrganizersRepo.addEditor(ctx, id, userId);
        // Asked of the row just written, through the one rule that decides
        // whether a grant is in force; a refusal rolls the insert back.
        if (!(await eventOrganizersRepo.activeEditorsFor(ctx, [id])).some((e) => e.userId === userId)) {
          throw new Problem("validationFailed", {
            fields: [{ path: "userId", code: "validationFailed", message: t(eventMessages).editorNotMember }],
          });
        }
        if (added) await notifyEventEditorAdded(ctx, { eventId: id, actorId: user.id, userId });
      });
    },
  });

  defineRoute(app, {
    method: "DELETE",
    url: "/events/:id/editors/:userId",
    // An organisers' write: every group of the event in the vouch (drizzle/0216).
    vouched: "organiser",
    visibility: AUTHENTICATED,
    summary: "Fjern en redaktør fra begivenheden.",
    description: "OSO-1228. `can.manageEditors`, as the `PUT`. 204 also when they were not one.",
    schema: { params: EditorParams },
    response: { noContent: true },
    handler: async (request) => {
      if (!request.optionalUser()) throw new Problem("unauthenticated");
      const { id, userId } = request.params;
      await request.data(async (ctx) => {
        await requireVisible(ctx, id);
        await requireCan(ctx, id, "canManageEditors");
        await eventOrganizersRepo.removeEditor(ctx, id, userId);
      });
    },
  });

  defineRoute(app, {
    method: "PUT",
    url: "/events/:id/mute",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Slå notifikationer om begivenheden fra.",
    description:
      "OSO-1228. For anyone who can open the event. Silences every " +
      "notification about it for the caller — sign-ups, its discussion, " +
      "changes, the reminder — except its cancellation. `muted` on the event.",
    schema: { params: EventIdParams },
    response: { noContent: true },
    handler: async (request) => {
      if (!request.optionalUser()) throw new Problem("unauthenticated");
      const { id } = request.params;
      await request.data(async (ctx) => {
        await requireVisible(ctx, id);
        await eventOrganizersRepo.setEventMuted(ctx, id, true);
      });
    },
  });

  defineRoute(app, {
    method: "DELETE",
    url: "/events/:id/mute",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Slå notifikationer om begivenheden til igen.",
    description: "OSO-1228. 204 also when they were not off.",
    schema: { params: EventIdParams },
    response: { noContent: true },
    handler: async (request) => {
      if (!request.optionalUser()) throw new Problem("unauthenticated");
      const { id } = request.params;
      await request.data(async (ctx) => {
        await requireVisible(ctx, id);
        await eventOrganizersRepo.setEventMuted(ctx, id, false);
      });
    },
  });
}
