import type { DataContext } from "../../data/context.ts";
import { eventsRepo, groupsRepo } from "../../data/index.ts";
import { Problem } from "../../http/problems.ts";
import { t } from "../../lib/i18n.ts";
import eventMessages from "../../messages/events.ts";
import type { RsvpStatus } from "../../schemas/events.ts";
import { joinGroup } from "../groups/join.ts";
import {
  notifyEventRsvp,
  withdrawEventAttendanceRequested,
  withdrawEventRsvp,
} from "../notifications/producers.ts";
import { refuseReviewAccountOutsideEvent } from "../users/review-account.ts";

/**
 * ANSWER AN EVENT — the capacity lock, the answer, the organiser's
 * notification and, with OSO-785's open sign-up, "become a member too".
 *
 * The CALLER decides that `userId` may answer (`can.rsvp`); this does the
 * answering, so `PUT /events/{id}/rsvp` and a sign-up redeemed from an e-mail
 * link take one path.
 *
 * THE JOIN: only for `going`/`interested`, only into the event's sign-up
 * group, and only for somebody with NO row there — a member, an applicant, a
 * banned or expelled person is left exactly as they are. It is the join
 * button's own path (`joinGroup`): an open public group makes them a member, a
 * group that approves members makes a PENDING request tagged with this event,
 * and its application questions are skipped. A request later declined leaves
 * the RSVP standing.
 */
export async function answerEvent(
  ctx: DataContext,
  input: {
    eventId: number;
    userId: number;
    status: RsvpStatus;
    /** The event's sign-up group when the caller asked to join it, else null. */
    joinGroupId: number | null;
  },
): Promise<eventsRepo.RsvpSummary> {
  const { eventId, userId, status } = input;

  /**
   * THE CAPACITY GATE, BEHIND A ROW LOCK. `lockEventForRsvp` takes
   * `SELECT … FOR UPDATE` on the event and then counts, inside this
   * transaction, so two people reaching for the last seat serialise instead
   * of both counting `capacity - 1`. See its comment for why a unique index
   * cannot express a cap on the SIZE OF A SET.
   */
  const before = await eventsRepo.lockEventForRsvp(ctx, eventId, userId);
  if (!before) throw new Problem("notFound");
  // OSO-1643 (D8): the organizers took them off; every way in ends here.
  if (status !== "not_going" && (await eventsRepo.isRemovedFromEvent(ctx, eventId, userId))) {
    throw new Problem("forbidden", { message: t(eventMessages).removedFromEvent });
  }
  // Saying `not_going` withdraws: it reaches nobody new.
  if (status !== "not_going") await refuseReviewAccountOutsideEvent(ctx, userId, eventId);

  if (
    status === "going" &&
    before.capacity != null &&
    before.goingCount >= before.capacity &&
    // Already going: their PUT is a no-op, and refusing it would 409 the
    // person holding the seat. `can.rsvpGoing` says the same.
    before.viewerStatus !== "going"
  ) {
    throw new Problem("eventAtCapacity");
  }

  await eventsRepo.setRsvp(ctx, eventId, userId, status);
  // An answer replaces a pending request; the organisers stop seeing it (OSO-1305).
  if (before.viewerStatus === "requested") {
    await withdrawEventAttendanceRequested(ctx, { eventId, requesterIds: [userId] });
  }
  // No longer going: the organisers' "deltager" row for them goes too.
  if (before.viewerStatus === "going" && status !== "going") {
    await withdrawEventRsvp(ctx, { eventId, userIds: [userId] });
  }

  /**
   * The organiser is told only when somebody NEWLY says they are going
   * (`was_new_going`), and the same call decides whether the event has just
   * reached capacity. `previousStatus` comes from the LOCKED read above, so a
   * double-click cannot notify twice.
   */
  await notifyEventRsvp(ctx, {
    eventId,
    actorId: userId,
    status,
    // A pending request was not an answer: going from one is newly going.
    previousStatus:
      before.viewerStatus === "requested" || before.viewerStatus === "declined"
        ? null
        : before.viewerStatus,
  });

  if (input.joinGroupId != null && status !== "not_going") {
    const access = await groupsRepo.loadGroupAccess(ctx, input.joinGroupId);
    if (access && access.status === null) {
      await joinGroup(ctx, access, userId, { applicationAnswers: null, viaEventId: eventId });
    }
  }

  return eventsRepo.rsvpSummary(ctx, eventId);
}
