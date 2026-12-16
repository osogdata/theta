import type { FastifyRequest } from "fastify";
import { eventsRepo, groupsRepo, organisationVouchesRepo } from "../../data/index.ts";
import { Problem } from "../../http/problems.ts";
import { reportError } from "../../sentry.ts";
import { answerEvent } from "./rsvp.ts";
import { requestAttendance } from "./attendance.ts";
import { reviewAccountOutsideEvent } from "../users/review-account.ts";
import { acceptInviteByJoining } from "../groups/join.ts";

/**
 * AN EVENT SIGN-UP CONFIRMED FROM ITS MAIL (OSO-785) — the half of the
 * anonymous form that runs when the link is spent, by
 * `POST /event-signups/redeem` — for a new account's `signup` token and an
 * existing one's `login` token alike.
 *
 * RUN UNDER THE PERSON'S NEW SESSION, after the one that minted it committed:
 * the RSVP and the join are their own acts, under RLS as them. Whatever
 * happens here, they stay signed in — the mail proved the address, and a
 * sign-up that can no longer be honoured is no reason to undo that.
 *
 *   going        the RSVP the form asked for;
 *   interested   the event filled up between the form and the click — the
 *                account and the join still happen;
 *   closed       open sign-up is no longer in force (switched off, the event
 *                no longer public, deleted): nothing is recorded;
 *   failed       something unexpected went wrong — reported, and the person
 *                lands on the event, which shows what was and was not done.
 *
 * Open sign-up IN FORCE is the gate, member or not: the person asked through
 * the form, and the form is what the organiser switched off.
 *
 * THE JOIN is the group the form's box named (`email_tokens.join_group_id`),
 * and only while it is still the event's sign-up group and one of its hosts:
 * a sign-up group changed since joins nobody to a group they were not shown.
 * Somebody invited to it is let in by the invitation (OSO-1486).
 *
 * INVITE-ONLY: the click is what proves the address, so it is the click that
 * reads the list. Listed, the person answers as above. Not listed, they
 * become an attendance REQUEST, with the form's note, and the join waits for
 * an approval (`requestPending: true`). Somebody already attending or already
 * declined is left as they are.
 */
export type SignupOutcome = "going" | "interested" | "closed" | "failed";

export interface SignupLanding {
  outcome: SignupOutcome;
  /** The sign-up became an attendance request waiting on the organisers. */
  requestPending: boolean;
  /** The event, with `?tilmelding=` for its banner — or the feed if it no longer opens. */
  redirect: string;
}

export async function confirmEventSignup(
  request: FastifyRequest,
  intent: {
    eventId: number;
    userId: number;
    joinGroupId: number | null;
    newAccount: boolean;
    note?: string | null;
  },
): Promise<SignupLanding> {
  try {
    return await request.data(async (ctx) => {
      const event = await eventsRepo.findEventForDiscussionPage(ctx, intent.eventId);
      if (!event) return { outcome: "closed", requestPending: false, redirect: "/feed" };
      const landing = (outcome: SignupOutcome): SignupLanding => ({
        outcome,
        requestPending: false,
        redirect:
          `/begivenheder/${event.id}?tilmelding=${outcome}` + (intent.newAccount ? "&velkommen=1" : ""),
      });
      if (!event.openSignup) return landing("closed");

      // As `PUT /events/{id}/rsvp`: a member of any of its groups joins no other.
      const facts = (await eventsRepo.eventViewerFactsFor(ctx, [event.id])).get(event.id);
      const named = intent.joinGroupId;
      const stillOffered =
        named != null &&
        event.signupGroupId === named &&
        ((await eventsRepo.signupState(ctx, event.id))?.groupIds.includes(named) ?? false);
      // On an organisation's vouch alone, the group only if the organisation runs it
      // (drizzle/0217): the sign-up still counts, as an unverified one does.
      const joinGroupId =
        stillOffered &&
        !facts?.isMember &&
        !(
          (await organisationVouchesRepo.isVouchedOnly(ctx, intent.userId)) &&
          !(await organisationVouchesRepo.scopeHas(ctx, intent.userId, named))
        )
          ? named
          : null;
      const answer = { eventId: event.id, userId: intent.userId, joinGroupId };
      // The app-store review account, outside its own groups: an answer to
      // give, not an error to report (src/modules/users/review-account.ts).
      if (await reviewAccountOutsideEvent(ctx, intent.userId, event.id)) {
        return { outcome: "failed", requestPending: false, redirect: `/begivenheder/${event.id}` };
      }
      // The decline beats the list, here as on `PUT /rsvp` (`can.rsvp`). Read
      // by user id: `event` was not read as this person, so its viewer fields
      // cannot say.
      const own = await eventsRepo.lockEventForRsvp(ctx, event.id, intent.userId);
      if (own?.viewerStatus === "declined" && !facts?.canEdit) return landing("closed");
      // OSO-1643 (D8): removed by the organizers.
      if (await eventsRepo.isRemovedFromEvent(ctx, event.id, intent.userId)) return landing("closed");
      if (event.inviteOnly && !facts?.isInvited) {
        if (own?.viewerStatus === "going" || own?.viewerStatus === "interested") {
          return landing(own.viewerStatus);
        }
        await requestAttendance(ctx, {
          eventId: event.id,
          userId: intent.userId,
          note: intent.note ?? null,
          joinGroupId,
        });
        return {
          // The enum is not widened for clients that switch on it; the page
          // shows the pending request, and the banner key says what happened.
          outcome: "failed",
          requestPending: true,
          redirect:
            `/begivenheder/${event.id}?tilmelding=requested` + (intent.newAccount ? "&velkommen=1" : ""),
        };
      }
      // OSO-1486: invited to the group the form offered, they are let in by
      // the invitation, not queued for approval; the join below then finds
      // them a member.
      if (joinGroupId != null) {
        const access = await groupsRepo.loadGroupAccess(ctx, joinGroupId);
        if (access) await acceptInviteByJoining(ctx, access, intent.userId);
      }
      try {
        await answerEvent(ctx, { ...answer, status: "going" });
        return landing("going");
      } catch (err) {
        // Refused in JS before any write, so the transaction is still good —
        // and the event row is still locked for the second answer.
        if (!(err instanceof Problem && err.code === "eventAtCapacity")) throw err;
        await answerEvent(ctx, { ...answer, status: "interested" });
        return landing("interested");
      }
    });
  } catch (err) {
    // Not "closed" — nobody closed it. Signed in either way (see the header):
    // the event page shows what was and was not recorded.
    request.log.error({ err, eventId: intent.eventId }, "event sign-up could not be applied");
    reportError(err, { requestId: request.id, where: "event-signup-confirm" });
    return { outcome: "failed", requestPending: false, redirect: `/begivenheder/${intent.eventId}` };
  }
}
